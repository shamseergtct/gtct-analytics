import { useEffect, useRef, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { docTypeLabel, pageUrl } from "../utils/clientDocs.js";

const LS_KEY = "gtct.floatingBill";
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function readBox() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const def = { x: Math.max(8, vw - 440), y: 80, w: Math.min(420, vw - 16), h: Math.min(620, vh - 100) };
  try {
    const s = JSON.parse(localStorage.getItem(LS_KEY) || "null");
    if (!s) return def;
    const w = clamp(Number(s.w) || def.w, 240, vw - 8);
    const h = clamp(Number(s.h) || def.h, 180, vh - 8);
    return { w, h, x: clamp(Number(s.x) || def.x, 0, vw - 120), y: clamp(Number(s.y) || def.y, 0, vh - 60) };
  } catch {
    return def;
  }
}

/** One page: an image drawn on a canvas (zoom + rotate), or a PDF in a frame. */
function PageView({ url, contentType, zoom, rotate, boxWidth }) {
  const canvasRef = useRef(null);
  const [img, setImg] = useState({ url: "", el: null, error: false });
  useEffect(() => {
    if (!url || contentType === "application/pdf") return undefined;
    let alive = true;
    const el = new Image();
    el.onload = () => { if (alive) setImg({ url, el, error: false }); };
    el.onerror = () => { if (alive) setImg({ url, el: null, error: true }); };
    el.src = url;
    return () => { alive = false; };
  }, [url, contentType]);
  const ready = img.url === url && img.el;
  useEffect(() => {
    if (!ready || !canvasRef.current) return;
    const el = img.el;
    const turned = rotate % 2 === 1;
    const c = canvasRef.current;
    c.width = turned ? el.naturalHeight : el.naturalWidth;
    c.height = turned ? el.naturalWidth : el.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.save();
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate((rotate * Math.PI) / 2);
    ctx.drawImage(el, -el.naturalWidth / 2, -el.naturalHeight / 2);
    ctx.restore();
  }, [ready, img.el, rotate]);
  if (contentType === "application/pdf") {
    return url ? <iframe title="PDF page" src={url} className="h-full w-full rounded bg-white" /> : null;
  }
  if (img.url === url && img.error) return <p className="p-4 text-sm text-rose-300">Could not load this page.</p>;
  if (!ready) return <p className="p-4 text-sm text-slate-400">Loading…</p>;
  return <canvas ref={canvasRef} style={{ width: Math.max(80, boxWidth - 16) * zoom, height: "auto", display: "block" }} />;
}

/**
 * Floating, movable, resizable bill window: read the client's document while
 * typing in the form underneath. Zoom, rotate, pages, minimise; remembers its place.
 * Give either docId (loads it) or doc + urls.
 */
export default function FloatingBill({ docId, doc: givenDoc = null, urls: givenUrls = null, clientId = "", onClose, onDone }) {
  const [box, setBox] = useState(readBox);
  const [min, setMin] = useState(false);
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [rotate, setRotate] = useState(0);
  const [loaded, setLoaded] = useState({ id: "", d: null, urls: [], error: "" });
  const bodyRef = useRef(null);
  const drag = useRef(null);

  useEffect(() => {
    if (givenDoc || !docId) return undefined;
    let alive = true;
    getDoc(doc(db, "client_documents", docId))
      .then(async (snap) => {
        const d = snap.exists() ? { id: snap.id, ...snap.data() } : null;
        const urls = d ? await Promise.all((d.pages || []).map((p) => pageUrl(p.path).catch(() => ""))) : [];
        if (alive) setLoaded({ id: docId, d, urls, error: d ? "" : "Document not found." });
      })
      .catch((err) => { if (alive) setLoaded({ id: docId, d: null, urls: [], error: err?.message || "Could not open the document." }); });
    return () => { alive = false; };
  }, [docId, givenDoc]);

  const d = givenDoc || (loaded.id === docId ? loaded.d : null);
  const urls = givenUrls || (loaded.id === docId ? loaded.urls : []);
  const error = givenDoc ? "" : loaded.id === docId ? loaded.error : "";
  const pages = d?.pages || [];
  const pg = Math.min(page, Math.max(0, pages.length - 1));

  // Remember place and size.
  useEffect(() => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(box)); } catch { /* ignore */ }
  }, [box]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return undefined;
    // Ctrl + wheel (or trackpad pinch) zooms; plain wheel scrolls the bill.
    const onWheel = (e) => {
      if (!e.ctrlKey && !e.altKey) return;
      e.preventDefault();
      setZoom((z) => clamp(Math.round((z + (e.deltaY < 0 ? 0.25 : -0.25)) * 100) / 100, 0.5, 4));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [min]);

  function startDrag(e, mode) {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { mode, sx: e.clientX, sy: e.clientY, box: { ...box },
      scroll: mode === "pan" && bodyRef.current ? { l: bodyRef.current.scrollLeft, t: bodyRef.current.scrollTop } : null };
  }
  function onMove(e) {
    const g = drag.current;
    if (!g) return;
    const dx = e.clientX - g.sx;
    const dy = e.clientY - g.sy;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (g.mode === "move") setBox({ ...g.box, x: clamp(g.box.x + dx, 0, vw - 120), y: clamp(g.box.y + dy, 0, vh - 40) });
    else if (g.mode === "size") setBox({ ...g.box, w: clamp(g.box.w + dx, 240, vw - g.box.x), h: clamp(g.box.h + dy, 180, vh - g.box.y) });
    else if (g.mode === "pan" && bodyRef.current && g.scroll) {
      bodyRef.current.scrollLeft = g.scroll.l - dx;
      bodyRef.current.scrollTop = g.scroll.t - dy;
    }
  }
  const endDrag = () => { drag.current = null; };

  const title = d ? `${docTypeLabel(d.type)}${d.clientName ? ` · ${d.clientName}` : ""}` : "Client document";
  const wrongShop = d && clientId && d.clientId !== clientId;
  const done = d && d.status !== "WAITING" && d.status !== "QUERY";
  const btn = "rounded-md border border-slate-600 px-2 py-0.5 text-xs text-slate-100 hover:bg-slate-700 disabled:opacity-40";

  if (min) {
    return (
      <div className="fixed bottom-3 right-3 z-[60] flex items-center gap-2 rounded-xl border border-sky-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 shadow-2xl">
        <span>📎 {title}</span>
        <button type="button" className={btn} onClick={() => setMin(false)}>Open</button>
        {onClose ? <button type="button" className={btn} aria-label="Close bill" onClick={onClose}>✕</button> : null}
      </div>
    );
  }
  return (
    <div
      className="fixed z-[60] flex flex-col overflow-hidden rounded-xl border border-sky-700 bg-slate-950 text-slate-100 shadow-2xl"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      onPointerMove={onMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      role="dialog"
      aria-label={`Bill: ${title}`}
    >
      <div className="flex cursor-move select-none items-center gap-2 border-b border-slate-800 bg-slate-900 px-2 py-1.5"
        onPointerDown={(e) => startDrag(e, "move")}>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">📎 {title}</span>
        <div className="flex items-center gap-1" onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" className={btn} aria-label="Zoom out" onClick={() => setZoom((z) => clamp(z - 0.25, 0.5, 4))}>−</button>
          <span className="w-10 text-center text-xs">{Math.round(zoom * 100)}%</span>
          <button type="button" className={btn} aria-label="Zoom in" onClick={() => setZoom((z) => clamp(z + 0.25, 0.5, 4))}>＋</button>
          <button type="button" className={btn} aria-label="Rotate" onClick={() => setRotate((r) => (r + 1) % 4)}>⟳</button>
          {onDone && d && !done ? (
            <button type="button" className={`${btn} border-emerald-700 text-emerald-200`} title="Mark this document done"
              onClick={() => onDone(d)}>✓ Done</button>
          ) : null}
          <button type="button" className={btn} aria-label="Minimise" onClick={() => setMin(true)}>—</button>
          {onClose ? <button type="button" className={btn} aria-label="Close bill" onClick={onClose}>✕</button> : null}
        </div>
      </div>
      {wrongShop ? <p className="bg-amber-950 px-2 py-1 text-xs text-amber-200">This document belongs to another shop. Switch to that shop before saving.</p> : null}
      {done ? <p className="bg-amber-950 px-2 py-1 text-xs text-amber-200">Already marked {d.status === "ENTERED" ? "entered" : "not needed"}.</p> : null}
      {d?.note ? <p className="border-b border-slate-800 px-2 py-1 text-xs text-slate-300">“{d.note}”</p> : null}
      <div
        ref={bodyRef}
        className={`relative flex-1 overflow-auto bg-slate-800/40 p-2 ${zoom > 1 ? "cursor-grab" : ""}`}
        onPointerDown={(e) => { if (zoom > 1 && pages[pg]?.contentType !== "application/pdf") startDrag(e, "pan"); }}
      >
        {error ? <p className="p-3 text-sm text-rose-300">{error}</p> : null}
        {!d && !error ? <p className="p-3 text-sm text-slate-400">Loading…</p> : null}
        {d && pages[pg] ? (
          <PageView url={urls[pg] || ""} contentType={pages[pg].contentType} zoom={zoom} rotate={rotate} boxWidth={box.w} />
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-slate-800 bg-slate-900 px-2 py-1 text-xs">
        <div className="flex items-center gap-1">
          <button type="button" className={btn} disabled={pg <= 0} onClick={() => { setPage(pg - 1); setRotate(0); }} aria-label="Previous page">◀</button>
          <span>{pages.length ? `${pg + 1} / ${pages.length}` : "–"}</span>
          <button type="button" className={btn} disabled={pg >= pages.length - 1} onClick={() => { setPage(pg + 1); setRotate(0); }} aria-label="Next page">▶</button>
        </div>
        {urls[pg] ? <a href={urls[pg]} target="_blank" rel="noreferrer" className="text-sky-300 underline">Open full</a> : <span />}
        <span className="cursor-nwse-resize select-none px-1 text-slate-400" aria-label="Resize" role="separator"
          onPointerDown={(e) => startDrag(e, "size")}>◢</span>
      </div>
    </div>
  );
}
