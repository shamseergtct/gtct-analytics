/**
 * Bill / document photos for the POS (PC and tablet): page thumbnails with size, and a page editor
 * (crop by corners or sides, rotate, retake, delete, filters Original / Clear / B&W document),
 * with compression when a photo is added. Used by 📄 Send document, Pay out, Quick payout and Transfer.
 */
function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

const CSS = `
.pp-pages{display:flex;flex-wrap:wrap;gap:.5rem;margin:.4rem 0}
.pp-pages:empty{display:none}
.pp-page{position:relative;width:72px;height:92px;border-radius:8px;border:1px solid #cbd5e1;overflow:hidden;background:#f8fafc;display:flex;align-items:center;justify-content:center;font-size:.72rem;text-align:center;cursor:pointer;padding:0}
.pp-page img{width:100%;height:100%;object-fit:cover}
.pp-x{position:absolute;top:3px;right:3px;width:26px;height:26px;min-height:0;padding:0;border-radius:6px;background:rgba(0,0,0,.65);color:#fff;border:0;font-size:.95rem;line-height:26px;cursor:pointer}
.pp-kb{position:absolute;left:0;right:0;bottom:0;background:rgba(15,23,42,.7);color:#fff;font-size:.68rem;padding:1px 0}
.pp-add{font-size:1.6rem;color:#1d4580}
.pp-sum{margin:.1rem 0 .4rem;font-size:.82rem;color:#64748b}
.pp-sum:empty{display:none}
.pp-dlg{border:0;outline:none;border-radius:16px;padding:0;max-width:560px;width:calc(100vw - 24px);box-shadow:0 18px 50px rgba(0,0,0,.3);font:inherit}
.pp-dlg::backdrop{background:rgba(15,23,42,.55)}
.pp-body{padding:1rem 1.1rem;max-height:calc(100vh - 32px);overflow:auto}
.pp-ed-top{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:.6rem}
.pp-ed-top h3{margin:0;font-size:1.05rem}
.pp-stage{position:relative;display:flex;justify-content:center;background:#0f172a;border-radius:12px;padding:4px;touch-action:none;user-select:none}
.pp-stage canvas{max-width:100%;display:block}
.pp-tools,.pp-filters{display:flex;flex-wrap:wrap;gap:.4rem;margin:.5rem 0}
.pp-tools button,.pp-filters button{min-height:40px;padding:0 .8rem;border-radius:10px}
.pp-filters button.on{background:#0c447c;color:#fff;border-color:#0c447c}
.pp-sub{color:#64748b;font-size:.8rem}
.pp-size{font-size:.85rem;color:#475569;margin:.2rem 0 .6rem}
@media (max-width:600px){
  .pp-dlg{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;margin:0;border-radius:0}
  .pp-body{max-height:100dvh;height:100dvh;box-sizing:border-box;padding:.7rem .8rem calc(.8rem + env(safe-area-inset-bottom))}
  .pp-ed-top h3{font-size:.95rem}
}`;
function ensureCss() {
  if (document.getElementById("pp-css")) return;
  const s = document.createElement("style");
  s.id = "pp-css";
  s.textContent = CSS;
  document.head.append(s);
}

/* ---------- photo pipeline: rotate · crop · filter · compress (PC and tablet) ---------- */
const MAX_SIDE = 2000; // long side in px: bills stay readable
const QUALITY = 0.72; // JPEG quality
const FILTERS = [["original", "Original"], ["clear", "Clear"], ["doc", "B&W document"]];
const FILTER_KEY = "gtct.docFilter";
function preferredFilter() {
  try { const v = localStorage.getItem(FILTER_KEY); return FILTERS.some(([k]) => k === v) ? v : "original"; } catch { return "original"; }
}
function rememberFilter(v) { try { localStorage.setItem(FILTER_KEY, v); } catch { /* ignore */ } }
const FULL = { x: 0, y: 0, w: 1, h: 1 };

async function loadBitmap(file) {
  try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { return createImageBitmap(file); }
}

/** Draws the photo rotated (0/90/180/270), cropped (0..1 of the rotated photo), long side ≤ maxSide, filtered. */
function renderPage(bmp, { rot = 0, crop = FULL, filter = "original" }, maxSide) {
  const rw = rot % 180 ? bmp.height : bmp.width;
  const rh = rot % 180 ? bmp.width : bmp.height;
  const cx = crop.x * rw, cy = crop.y * rh, cw = Math.max(1, crop.w * rw), ch = Math.max(1, crop.h * rh);
  const k = Math.min(1, maxSide / Math.max(cw, ch));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(cw * k));
  c.height = Math.max(1, Math.round(ch * k));
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.save();
  ctx.scale(k, k);
  ctx.translate(-cx, -cy);
  if (rot === 90) { ctx.translate(rw, 0); ctx.rotate(Math.PI / 2); }
  else if (rot === 180) { ctx.translate(rw, rh); ctx.rotate(Math.PI); }
  else if (rot === 270) { ctx.translate(0, rh); ctx.rotate(-Math.PI / 2); }
  ctx.drawImage(bmp, 0, 0);
  ctx.restore();
  applyFilter(c, filter);
  return c;
}

function applyFilter(c, filter) {
  if (filter !== "clear" && filter !== "doc") return;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  const w = c.width, h = c.height, n = w * h;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  if (filter === "clear") {
    // Auto levels on brightness (1% / 99%), a touch brighter, then a light sharpen.
    const hist = new Uint32Array(256);
    for (let p = 0; p < d.length; p += 4) hist[(d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8]++;
    let lo = 0, hi = 255, acc = 0;
    while (lo < 255 && (acc += hist[lo]) < n * 0.01) lo++;
    acc = 0;
    while (hi > 0 && (acc += hist[hi]) < n * 0.01) hi--;
    if (hi - lo > 20) {
      const lut = new Uint8ClampedArray(256);
      for (let v = 0; v < 256; v++) lut[v] = Math.pow(Math.min(1, Math.max(0, (v - lo) / (hi - lo))), 0.9) * 255;
      for (let p = 0; p < d.length; p += 4) { d[p] = lut[d[p]]; d[p + 1] = lut[d[p + 1]]; d[p + 2] = lut[d[p + 2]]; }
    }
    sharpen(d, w, h, 0.5);
    ctx.putImageData(img, 0, 0);
    return;
  }
  // B&W document: divide by the local paper brightness (removes shadows), then white paper / dark ink.
  const gray = new Uint8ClampedArray(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) gray[i] = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8;
  const bg = paperBrightness(gray, w, h);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    let t = gray[i] / Math.max(24, bg[i]);
    t = Math.min(1, Math.max(0, (t - 0.45) / 0.45));
    const v = Math.pow(t, 1.6) * 255;
    d[p] = d[p + 1] = d[p + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
}

/** Local paper brightness: blurred brightness at 1/16 size, scaled back up. */
function paperBrightness(gray, w, h) {
  const g = document.createElement("canvas");
  g.width = w; g.height = h;
  const gctx = g.getContext("2d", { willReadFrequently: true });
  const gi = gctx.createImageData(w, h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) { gi.data[p] = gi.data[p + 1] = gi.data[p + 2] = gray[i]; gi.data[p + 3] = 255; }
  gctx.putImageData(gi, 0, 0);
  const sw = Math.max(1, Math.round(w / 16)), sh = Math.max(1, Math.round(h / 16));
  const s = document.createElement("canvas");
  s.width = sw; s.height = sh;
  const sctx = s.getContext("2d");
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(g, 0, 0, sw, sh);
  // Lift the small image towards its brightest neighbour so dark text does not darken the "paper".
  const sd = sctx.getImageData(0, 0, sw, sh);
  const src = new Uint8ClampedArray(sw * sh);
  for (let i = 0; i < src.length; i++) src[i] = sd.data[i * 4];
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let m = 0;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(sh - 1, y + 1); yy++)
      for (let xx = Math.max(0, x - 1); xx <= Math.min(sw - 1, x + 1); xx++) m = Math.max(m, src[yy * sw + xx]);
    const p = (y * sw + x) * 4;
    sd.data[p] = sd.data[p + 1] = sd.data[p + 2] = m;
  }
  sctx.putImageData(sd, 0, 0);
  gctx.imageSmoothingQuality = "high";
  gctx.drawImage(s, 0, 0, w, h);
  const big = gctx.getImageData(0, 0, w, h).data;
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0; i < out.length; i++) out[i] = big[i * 4];
  return out;
}

function sharpen(d, w, h, amount) {
  const src = new Uint8ClampedArray(d);
  const a = amount, c = 1 + 4 * amount;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) {
        d[p + k] = c * src[p + k] - a * (src[p + k - 4] + src[p + k + 4] + src[p + k - w * 4] + src[p + k + w * 4]);
      }
    }
  }
}

function canvasToFile(c, name = "page.jpg") {
  return new Promise((resolve) => c.toBlob((b) => resolve(b ? new File([b], name, { type: "image/jpeg" }) : null), "image/jpeg", QUALITY));
}

/** One page: the original stays in memory so crop / filter can be redone without losing quality. */
export async function makePage(file, filter = preferredFilter()) {
  if (!file.type.startsWith("image/")) return { orig: file, out: file, image: false };
  const page = { orig: file, out: file, image: true, rot: 0, crop: { ...FULL }, filter };
  try {
    page.bmp = await loadBitmap(file);
    page.out = (await canvasToFile(renderPage(page.bmp, page, MAX_SIDE))) || file;
  } catch { /* keep the original */ }
  return page;
}

export const kb = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);


function toBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(new Error("Could not read the photo."));
    r.readAsDataURL(file);
  });
}

/** Pages ready for the POS API: [{ contentType, name, data (base64) }]. */
export async function toUploadPages(pages) {
  const out = [];
  for (let i = 0; i < pages.length; i += 1) {
    const f = pages[i].out;
    if (f.size > 10 * 1024 * 1024) throw new Error(`Page ${i + 1} is larger than 10 MB.`);
    out.push({ contentType: f.type === "application/pdf" ? "application/pdf" : "image/jpeg", name: pages[i].orig.name || "", data: await toBase64(f) });
  }
  return out;
}

/** Page editor in its own window (works on top of any POS window). */
export function openPageEditor(pages, i, { onChange, onRetake } = {}) {
  const pg = pages[i];
  if (!pg || !pg.image || !pg.bmp) return;
  ensureCss();
  const dlg = el("dialog", "pp-dlg");
  dlg.setAttribute("aria-label", "Edit photo");
  const body = el("div", "pp-body");
  dlg.append(body);
  document.body.append(dlg);
  let closed = false;
  function close(changed) {
    if (closed) return;
    closed = true;
    try { dlg.close(); } catch { /* ignore */ }
    dlg.remove();
    if (changed && onChange) onChange();
  }
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(false); });
  dlg.showModal();

    const st = { rot: pg.rot, crop: { ...pg.crop }, filter: pg.filter };

    const top = el("div", "pp-ed-top");
    const back = el("button", "btn ghost", "← Back");
    back.type = "button";
    back.addEventListener("click", () => close(false));
    const del = el("button", "btn ghost", "🗑 Delete page");
    del.type = "button";
    del.style.color = "#a32d2d";
    del.addEventListener("click", () => { pages.splice(i, 1); close(true); });
    top.append(back, el("h3", "", `Page ${i + 1} of ${pages.length}`), del);

    const stage = el("div", "pp-stage");
    const cv = el("canvas");
    cv.setAttribute("aria-label", "Crop area: drag the corners or the frame");
    stage.append(cv);

    const tools = el("div", "pp-tools");
    const mk = (label, fn, aria) => { const b = el("button", "btn ghost", label); b.type = "button"; if (aria) b.setAttribute("aria-label", aria); b.addEventListener("click", fn); tools.append(b); return b; };
    mk("↻ Rotate", () => { st.rot = (st.rot + 90) % 360; st.crop = { ...FULL }; base = null; draw(); void size(); });
    mk("⤢ Full page", () => { st.crop = { ...FULL }; draw(); void size(); }, "Reset crop");
    mk("📷 Retake", () => { close(false); if (onRetake) onRetake(i); });

    const filters = el("div", "pp-filters");
    const paintFilters = () => filters.replaceChildren(...FILTERS.map(([v, label]) => {
      const b = el("button", `btn ghost${v === st.filter ? " on" : ""}`, label);
      b.type = "button";
      b.addEventListener("click", () => { st.filter = v; base = null; paintFilters(); draw(); void size(); });
      return b;
    }));
    paintFilters();
    const sizeLine = el("p", "pp-size", "");
    const use = el("button", "btn primary", "✓ Use this page");
    use.type = "button";
    use.style.minHeight = "48px";
    use.style.width = "100%";
    use.addEventListener("click", async () => {
      use.disabled = true;
      use.textContent = "Saving…";
      const f = await canvasToFile(renderPage(pg.bmp, st, MAX_SIDE));
      if (f) Object.assign(pg, { out: f, rot: st.rot, crop: { ...st.crop }, filter: st.filter });
      rememberFilter(st.filter);
      close(true);
    });
    body.replaceChildren(top, stage, tools, el("div", "pp-sub", "Filter"), filters, sizeLine, use);

    // Preview: whole (rotated, filtered) photo, crop frame on top.
    let base = null; // { c, w, h }
    let view = { k: 1, w: 0, h: 0 };
    function ensureBase() {
      if (base) return base;
      const c = renderPage(pg.bmp, { rot: st.rot, crop: FULL, filter: st.filter }, 1000);
      base = { c, w: c.width, h: c.height };
      return base;
    }
    function draw() {
      const b = ensureBase();
      const maxW = Math.min(520, (body.clientWidth || 520) - 20);
      const maxH = Math.max(240, Math.round(window.innerHeight * 0.5));
      const M = 14; // room around the photo so corner / side handles are never cut off
      const k = Math.min((maxW - 2 * M) / b.w, (maxH - 2 * M) / b.h);
      const dpr = window.devicePixelRatio || 1;
      view = { k, w: Math.round(b.w * k), h: Math.round(b.h * k), m: M };
      cv.width = Math.round((view.w + 2 * M) * dpr);
      cv.height = Math.round((view.h + 2 * M) * dpr);
      cv.style.width = `${view.w + 2 * M}px`;
      cv.style.height = `${view.h + 2 * M}px`;
      const ctx = cv.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, M * dpr, M * dpr);
      ctx.clearRect(-M, -M, view.w + 2 * M, view.h + 2 * M);
      ctx.drawImage(b.c, 0, 0, view.w, view.h);
      const r = { x: st.crop.x * view.w, y: st.crop.y * view.h, w: st.crop.w * view.w, h: st.crop.h * view.h };
      ctx.fillStyle = "rgba(15,23,42,.55)";
      ctx.fillRect(0, 0, view.w, r.y);
      ctx.fillRect(0, r.y + r.h, view.w, view.h - r.y - r.h);
      ctx.fillRect(0, r.y, r.x, r.h);
      ctx.fillRect(r.x + r.w, r.y, view.w - r.x - r.w, r.h);
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.fillStyle = "#fff";
      for (const [x, y] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]) {
        ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      // Side handles: move one edge only.
      const bar = (x, y, horizontal) => {
        const bw = horizontal ? 28 : 8, bh = horizontal ? 8 : 28;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x - bw / 2, y - bh / 2, bw, bh, 4); else ctx.rect(x - bw / 2, y - bh / 2, bw, bh);
        ctx.fill(); ctx.stroke();
      };
      bar(r.x + r.w / 2, r.y, true);
      bar(r.x + r.w / 2, r.y + r.h, true);
      bar(r.x, r.y + r.h / 2, false);
      bar(r.x + r.w, r.y + r.h / 2, false);
    }
    let sizeTimer = 0;
    async function size() {
      clearTimeout(sizeTimer);
      sizeLine.textContent = "Size: …";
      sizeTimer = setTimeout(async () => {
        const f = await canvasToFile(renderPage(pg.bmp, st, MAX_SIDE));
        sizeLine.textContent = `Size: ${kb(pg.orig.size)} photo → ${f ? kb(f.size) : "?"} to send`;
      }, 250);
    }

    // Crop frame: drag a corner, or drag inside to move it.
    let drag = null;
    // Pointer → 0..1 of the photo (the canvas has a margin of view.m px around it).
    const pos = (e) => {
      const b = cv.getBoundingClientRect();
      const sx = b.width / (view.w + 2 * view.m), sy = b.height / (view.h + 2 * view.m);
      return { x: ((e.clientX - b.left) / sx - view.m) / view.w, y: ((e.clientY - b.top) / sy - view.m) / view.h };
    };
    // What is under the pointer: a corner (tl/tr/bl/br), a side (t/b/l/r), inside (move) or nothing.
    function hitTest(p) {
      const c = st.crop;
      const nx = 22 / Math.max(1, view.w), ny = 22 / Math.max(1, view.h);
      const corners = { tl: [c.x, c.y], tr: [c.x + c.w, c.y], bl: [c.x, c.y + c.h], br: [c.x + c.w, c.y + c.h] };
      const corner = Object.entries(corners).find(([, [x, y]]) => Math.abs(p.x - x) < nx && Math.abs(p.y - y) < ny);
      if (corner) return corner[0];
      const inX = p.x > c.x && p.x < c.x + c.w, inY = p.y > c.y && p.y < c.y + c.h;
      if (inX && Math.abs(p.y - c.y) < ny) return "t";
      if (inX && Math.abs(p.y - (c.y + c.h)) < ny) return "b";
      if (inY && Math.abs(p.x - c.x) < nx) return "l";
      if (inY && Math.abs(p.x - (c.x + c.w)) < nx) return "r";
      if (inX && inY) return "move";
      return null;
    }
    const CURSOR = { tl: "nwse-resize", br: "nwse-resize", tr: "nesw-resize", bl: "nesw-resize", t: "ns-resize", b: "ns-resize", l: "ew-resize", r: "ew-resize", move: "move" };
    cv.addEventListener("pointerdown", (e) => {
      const p = pos(e);
      const hit = hitTest(p);
      if (!hit) return;
      drag = { corner: hit, start: p, crop: { ...st.crop } };
      cv.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    cv.addEventListener("pointermove", (e) => {
      if (!drag) { cv.style.cursor = CURSOR[hitTest(pos(e))] || "default"; return; }
      const p = pos(e);
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      const o = drag.crop, MIN = 0.08;
      let { x, y, w, h } = o;
      if (drag.corner === "move") {
        x = Math.min(1 - w, Math.max(0, o.x + dx));
        y = Math.min(1 - h, Math.max(0, o.y + dy));
      } else {
        let x1 = o.x, y1 = o.y, x2 = o.x + o.w, y2 = o.y + o.h;
        if (drag.corner.includes("l")) x1 = Math.min(x2 - MIN, Math.max(0, o.x + dx));
        if (drag.corner.includes("r")) x2 = Math.max(x1 + MIN, Math.min(1, o.x + o.w + dx));
        if (drag.corner.includes("t")) y1 = Math.min(y2 - MIN, Math.max(0, o.y + dy));
        if (drag.corner.includes("b")) y2 = Math.max(y1 + MIN, Math.min(1, o.y + o.h + dy));
        x = x1; y = y1; w = x2 - x1; h = y2 - y1;
      }
      st.crop = { x, y, w, h };
      draw();
    });
    const end = () => { if (drag) { drag = null; void size(); } };
    cv.addEventListener("pointerup", end);
    cv.addEventListener("pointercancel", end);

    draw();
    void size();
}

/**
 * Photo picker: file inputs (camera / files) → pages with thumbnails, size, tap to edit.
 * Returns { pages, upload(), clear(), paint(), ready() }.
 */
export function photoPicker({ inputs, box, summary, onChange, addTile = true, max = 20, hint = "tap a page to crop, rotate, retake or change the filter" }) {
  ensureCss();
  const pages = [];
  let retakeAt = -1;
  let pending = Promise.resolve();
  box.classList.add("pp-pages");
  const camera = inputs[0];
  function paint() {
    box.replaceChildren(...pages.map((pg, i) => {
      const tile = el("div", "pp-page");
      tile.setAttribute("role", "button");
      tile.setAttribute("aria-label", `Edit page ${i + 1}`);
      if (pg.image) {
        const img = el("img");
        img.src = URL.createObjectURL(pg.out);
        img.alt = `Page ${i + 1}`;
        tile.append(img);
        tile.addEventListener("click", () => edit(i));
      } else tile.append(el("span", "", `📄 ${pg.orig.name || "PDF"}`));
      tile.append(el("span", "pp-kb", kb(pg.out.size)));
      const rm = el("button", "pp-x", "✕");
      rm.type = "button";
      rm.setAttribute("aria-label", `Remove page ${i + 1}`);
      rm.addEventListener("click", (e) => { e.stopPropagation(); pages.splice(i, 1); paint(); });
      tile.append(rm);
      return tile;
    }));
    if (pages.length && addTile && pages.length < max) {
      const more = el("button", "pp-page pp-add", "+");
      more.type = "button";
      more.setAttribute("aria-label", "Add page");
      more.addEventListener("click", () => camera.click());
      box.append(more);
    }
    if (summary) {
      const sum = pages.reduce((a, pg) => a + pg.out.size, 0);
      summary.classList.add("pp-sum");
      summary.textContent = pages.length ? `${pages.length} page${pages.length === 1 ? "" : "s"} · ${kb(sum)}${hint ? ` · ${hint}` : ""}` : "";
    }
    if (onChange) onChange(pages);
  }
  function edit(i) {
    openPageEditor(pages, i, { onChange: paint, onRetake: (j) => { retakeAt = j; camera.click(); } });
  }
  async function add(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    if (summary) summary.textContent = "Preparing photo…";
    if (retakeAt >= 0 && retakeAt < pages.length) {
      const i = retakeAt;
      retakeAt = -1;
      pages[i] = await makePage(list[0], pages[i].filter || preferredFilter());
      paint();
      if (pages[i].image) edit(i);
      return;
    }
    retakeAt = -1;
    for (const f of list) {
      if (pages.length >= max) break;
      pages.push(await makePage(f));
    }
    paint();
  }
  for (const input of inputs) {
    input.addEventListener("change", () => {
      if (input !== camera) retakeAt = -1;
      const files = Array.from(input.files || []);
      input.value = "";
      pending = pending.then(() => add(files));
    });
  }
  paint();
  return {
    pages,
    paint,
    ready: () => pending,
    async upload() { await pending; return toUploadPages(pages); },
    clear() { pages.length = 0; paint(); },
  };
}
