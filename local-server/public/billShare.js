/**
 * Send the bill to the customer on WhatsApp — the exact cashier receipt as a picture (main), PDF, or text.
 * WhatsApp cannot take a file from another app by itself: the picture is copied, WhatsApp opens on the
 * customer's chat, staff press Ctrl+V and Send. Nothing is sent or stored by the POS.
 */

const FONT = '"Courier New", Consolas, "DejaVu Sans Mono", Menlo, monospace';
let dialog = null;
const JOINED_SCRIPT = /[\u0590-\u08FF\u0900-\u0DFF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** WhatsApp number: digits; 8-digit Bahrain numbers get 973; 00 prefix dropped. */
export function waDigits(phone) {
  let d = String(phone || "").replace(/[^0-9]/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 8) d = `973${d}`;
  return d.length >= 8 && d.length <= 15 ? d : "";
}

/** Draw the receipt text on a white canvas (2× for a sharp picture on phones). */
export function receiptCanvas(text, { fontPx = 15, scale = 2 } = {}) {
  const lines = String(text || "").split("\n");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  ctx.font = `${fontPx}px ${FONT}`;
  const cw = ctx.measureText("M").width;
  const lh = Math.round(fontPx * 1.35);
  const padX = 20;
  const padY = 22;
  const cols = Math.max(32, ...lines.map((l) => l.length));
  canvas.width = Math.ceil((padX * 2 + cols * cw) * scale);
  canvas.height = Math.ceil((padY * 2 + lines.length * lh) * scale);
  const c = canvas.getContext("2d");
  c.scale(scale, scale);
  c.fillStyle = "#ffffff";
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.fillStyle = "#111111";
  c.font = `${fontPx}px ${FONT}`;
  c.textBaseline = "top";
  c.direction = "ltr"; // a receipt line reads left to right even when the item name is Arabic
  lines.forEach((l, i) => {
    const y = padY + i * lh;
    const grid = (str, col) => { for (let k = 0; k < str.length; k += 1) c.fillText(str[k], padX + (col + k) * cw, y); };
    if (!JOINED_SCRIPT.test(l)) {
      // Latin: character by character on the grid so columns line up exactly like the printer.
      grid(l, 0);
      return;
    }
    // Arabic / Indian scripts: the name is drawn whole (letters join); the amount stays in its column.
    const m = l.match(/^(.*?\S)(\s{2,}[\x20-\x7E\u00A0-\u00FF]*)$/);
    c.fillText(m ? m[1] : l, padX, y);
    if (m) grid(m[2], m[1].length);
  });
  return canvas;
}

function canvasBlob(canvas, type = "image/png", quality) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not make the picture."))), type, quality));
}

/** A one-page PDF (80 mm wide) holding the receipt picture. */
export async function receiptPdf(canvas, widthMm = 80) {
  const jpeg = new Uint8Array(await (await canvasBlob(canvas, "image/jpeg", 0.92)).arrayBuffer());
  const w = Math.round(widthMm * 2.83465 * 100) / 100; // mm → points
  const h = Math.round((canvas.height / canvas.width) * w * 100) / 100;
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let length = 0;
  const push = (chunk) => { const b = typeof chunk === "string" ? enc.encode(chunk) : chunk; parts.push(b); length += b.length; };
  const obj = (n, body) => { offsets[n] = length; push(`${n} 0 obj\n`); body(); push("\nendobj\n"); };
  push("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n");
  obj(1, () => push("<< /Type /Catalog /Pages 2 0 R >>"));
  obj(2, () => push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"));
  obj(3, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`));
  obj(4, () => {
    push(`<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
    push(jpeg);
    push("\nendstream");
  });
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
  obj(5, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
  const xref = length;
  push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => `${String(offsets[n]).padStart(10, "0")} 00000 n \n`).join("")}`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Web link (backup when the WhatsApp app is not on this PC). */
function waWebUrl(digits, text) {
  return `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

/** Opens the WhatsApp Desktop app straight on the customer's chat (no browser page in between). */
function openWhatsApp(digits, text) {
  const a = document.createElement("a");
  a.href = `whatsapp://send?phone=${digits}${text ? `&text=${encodeURIComponent(text)}` : ""}`;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function ensureDialog() {
  if (dialog) return dialog;
  const style = document.createElement("style");
  style.textContent = `
    #bill-share-dialog{max-width:440px;width:calc(100% - 24px);border:0;border-radius:16px;padding:0}
    #bill-share-dialog::backdrop{background:rgba(15,23,42,.45)}
    .bs-in{padding:16px;display:flex;flex-direction:column;gap:10px}
    .bs-head{display:flex;justify-content:space-between;align-items:center;gap:8px}
    .bs-head h2{margin:0;font-size:18px}
    .bs-in label{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:600}
    .bs-in input{height:44px;border:1px solid #cbd5e1;border-radius:10px;padding:0 12px;font:inherit;font-size:16px}
    .bs-pic{background:#f1f5f9;border:1px solid #e2e8f0;border-radius:10px;padding:8px;max-height:360px;overflow:auto;display:flex;justify-content:center;align-items:flex-start}
    .bs-pic img{width:100%;max-width:340px;height:auto;border-radius:8px;box-shadow:0 2px 8px rgba(15,23,42,.12)}
    .bs-actions{display:flex;gap:8px;flex-wrap:wrap}
    .bs-wa{background:#15803d!important;border-color:#15803d!important;color:#fff!important}
    .bs-steps{margin:0;padding-left:20px;font-size:13px;line-height:1.5}
    .bs-msg{margin:0;font-size:13px;padding:8px 10px;border-radius:10px;background:#ecfdf5;color:#065f46}
    .bs-msg.err{background:#fef2f2;color:#991b1b}
    .bs-msg a{color:inherit;font-weight:600}
    .bs-note{margin:0;font-size:12px;color:#52606d}`;
  document.head.appendChild(style);
  dialog = document.createElement("dialog");
  dialog.id = "bill-share-dialog";
  dialog.setAttribute("aria-label", "Send the bill to the customer");
  document.body.appendChild(dialog);
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  return dialog;
}

/**
 * Open the "Send bill" window for one order.
 * @param {string} orderId
 * @param {{ fetchJson?: (path:string)=>Promise<{ok:boolean,status:number,json:any}> }} [opts]
 */
export async function openSendBill(orderId, opts = {}) {
  const d = ensureDialog();
  d.innerHTML = `<div class="bs-in"><div class="bs-head"><h2>Send the bill</h2><button type="button" class="btn ghost" data-bs="close">Close</button></div><p class="bs-note">Preparing the bill…</p></div>`;
  d.querySelector('[data-bs="close"]').addEventListener("click", () => d.close());
  if (!d.open) d.showModal();
  let res;
  try {
    if (opts.fetchJson) res = await opts.fetchJson(`/v1/orders/${encodeURIComponent(orderId)}/bill-share`);
    else {
      const r = await fetch(`/v1/orders/${encodeURIComponent(orderId)}/bill-share`, { credentials: "same-origin", headers: { Accept: "application/json" } });
      res = { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
    }
  } catch {
    res = { ok: false, json: { error: "Could not reach the POS. Try again." } };
  }
  if (!res.ok) {
    d.querySelector(".bs-note").outerHTML = `<p class="bs-msg err" role="alert">${esc(res.json?.error || "Could not prepare the bill.")}</p>`;
    return;
  }
  const bill = res.json;
  // Designed invoice picture; the plain receipt picture if anything goes wrong.
  let canvas = null;
  let designed = false;
  if (bill.invoice) {
    try {
      canvas = await invoiceCanvas(bill.invoice);
      designed = true;
    } catch {
      canvas = null;
    }
  }
  if (!canvas) canvas = receiptCanvas(bill.text);
  const preview = canvas.toDataURL("image/png");
  const fileBase = `Bill-${String(bill.orderNumber || "order").replace(/[^A-Za-z0-9_-]/g, "")}`;
  d.innerHTML = `<div class="bs-in">
    <div class="bs-head"><h2>Send bill ${esc(bill.orderNumber)}</h2><button type="button" class="btn ghost" data-bs="close">Close</button></div>
    <label>Customer WhatsApp number
      <input id="bs-phone" type="tel" inputmode="tel" data-vk="tel" autocomplete="off" value="${esc(bill.whatsapp ? `+${bill.whatsapp}` : bill.phone)}" placeholder="e.g. 3345 0414" />
    </label>
    <div class="bs-pic"><img alt="The bill as a picture" src="${preview}" /></div>
    <div class="bs-actions">
      <button type="button" class="btn primary bs-wa" data-bs="image">Send bill as image</button>
      <button type="button" class="btn ghost" data-bs="pdf">Save PDF</button>
      <button type="button" class="btn ghost" data-bs="text">Send as text</button>
    </div>
    <p class="bs-msg" id="bs-msg" role="status" hidden></p>
    <ol class="bs-steps">
      <li>Tap <b>Send bill as image</b>: the picture is copied and WhatsApp opens on the customer's chat.</li>
      <li>In WhatsApp press <b>Ctrl+V</b>, then <b>Send</b>.</li>
    </ol>
    <p class="bs-note">Save PDF: for company customers (attach the file in WhatsApp). Send as text: when the picture cannot be copied. Nothing is sent by the POS itself.</p>
  </div>`;
  const $ = (sel) => d.querySelector(sel);
  const say = (text, err = false, web = "") => {
    const m = $("#bs-msg");
    m.hidden = false;
    m.textContent = text;
    m.classList.toggle("err", err);
    if (web) {
      // Backup if the WhatsApp app did not open (not installed on this PC).
      const link = document.createElement("a");
      link.href = web;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "WhatsApp did not open? Open in WhatsApp Web";
      m.append(document.createElement("br"), link);
    }
  };
  const number = () => {
    const digits = waDigits($("#bs-phone").value);
    if (!digits) { say("Type the customer's WhatsApp number first.", true); $("#bs-phone").focus(); }
    return digits;
  };
  $('[data-bs="close"]').addEventListener("click", () => d.close());

  $('[data-bs="image"]').addEventListener("click", async () => {
    const digits = number();
    if (!digits) return;
    let copied = false;
    try {
      if (navigator.clipboard?.write && window.ClipboardItem && window.isSecureContext) {
        await navigator.clipboard.write([new window.ClipboardItem({ "image/png": canvasBlob(canvas) })]);
        copied = true;
      }
    } catch { copied = false; }
    if (!copied) download(await canvasBlob(canvas), `${fileBase}.png`);
    openWhatsApp(digits, bill.caption);
    say(copied
      ? "Picture copied. In WhatsApp press Ctrl+V, then Send."
      : "This PC could not copy the picture, so it was saved as a file. In WhatsApp, attach it (📎) and Send.", false, waWebUrl(digits, bill.caption));
  });

  $('[data-bs="pdf"]').addEventListener("click", async () => {
    try {
      download(await receiptPdf(canvas, designed ? 105 : 80), `${fileBase}.pdf`);
      say("PDF saved (Downloads). Attach it in WhatsApp (📎) and Send.");
    } catch {
      say("Could not make the PDF.", true);
    }
  });

  $('[data-bs="text"]').addEventListener("click", () => {
    const digits = number();
    if (!digits) return;
    // ``` keeps WhatsApp's fixed-width font, so the columns line up like the printed bill.
    const msg = "```\n" + bill.text + "\n```";
    openWhatsApp(digits, msg);
    say("WhatsApp opened with the bill as text. Press Send there.", false, waWebUrl(digits, msg));
  });
}

/* ---------- Designed customer copy (picture / PDF) ---------- */

const SANS = '"Segoe UI", system-ui, -apple-system, Roboto, "Noto Sans", Arial, sans-serif';

function mixWhite(hex, amount) {
  const n = parseInt(String(hex).slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const m = (c) => Math.round(c + (255 - c) * amount);
  return `rgb(${m(r)}, ${m(g)}, ${m(b)})`;
}

function loadImage(url, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    const done = (ok) => { clearTimeout(t); resolve(ok ? img : null); };
    const t = setTimeout(() => done(false), timeoutMs);
    img.onload = () => done(img.naturalWidth > 0);
    img.onerror = () => done(false);
    img.src = url;
  });
}

function wrapText(ctx, text, maxWidth) {
  const out = [];
  for (const para of String(text || "").split(/\r?\n/)) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = "";
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width <= maxWidth || !line) {
        line = test;
        // A single word wider than the line: cut it.
        while (ctx.measureText(line).width > maxWidth && line.length > 1) {
          let cut = line.length - 1;
          while (cut > 1 && ctx.measureText(line.slice(0, cut)).width > maxWidth) cut -= 1;
          out.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      } else {
        out.push(line);
        line = w;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const STATUS_COLORS = {
  paid: { bg: "#ecfdf3", border: "#bbf7d0", ink: "#15803d" },
  due: { bg: "#fff7ed", border: "#fed7aa", ink: "#b45309" },
  credit: { bg: "#eff6ff", border: "#bfdbfe", ink: "#1d4ed8" },
};

/** Lays out (draw=false: only measures) the invoice; returns the height used. */
function paintInvoice(ctx, inv, logo, W, draw) {
  const brand = inv.color || "#0f3d5e";
  const soft = mixWhite(brand, 0.9);
  const ink = "#1f2933";
  const muted = "#6b7785";
  const P = 28;
  const inner = W - P * 2;
  let y = 0;
  const font = (px, weight = 400) => { ctx.font = `${weight} ${px}px ${SANS}`; };
  const text = (str, x, yy, { color = ink, align = "left" } = {}) => {
    if (!draw) return;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(str, x, yy);
  };
  ctx.textBaseline = "top";
  ctx.direction = "ltr";

  /* Header band */
  const headTop = y;
  y += 24;
  const logoSize = logo ? 60 : 0;
  font(23, 700);
  const nameX = P + (logo ? logoSize + 14 : 0);
  const nameLines = wrapText(ctx, inv.shop.name || "", inner - (logo ? logoSize + 14 : 0));
  font(13);
  const legalLines = inv.shop.legalName ? wrapText(ctx, inv.shop.legalName, inner - (logo ? logoSize + 14 : 0)) : [];
  const nameBlockH = nameLines.length * 29 + legalLines.length * 18;
  const topRowH = Math.max(logoSize, nameBlockH);
  const nameY = y + (topRowH - nameBlockH) / 2;
  const subStart = y + topRowH + 14;
  // Sub row: address/contact (left) and title/registrations (right).
  const rightW = Math.min(240, inner * 0.46);
  const leftW = inner - rightW - 16;
  font(13);
  const leftLines = [
    ...(inv.shop.address ? wrapText(ctx, inv.shop.address, leftW) : []),
    ...(inv.shop.contact ? wrapText(ctx, inv.shop.contact, leftW) : []),
  ];
  const rightRows = [{ t: inv.shop.title, f: [13, 700] }];
  if (inv.shop.localTitle) rightRows.push({ t: inv.shop.localTitle, f: [14, 600] });
  for (const r of inv.shop.regs || []) rightRows.push({ t: r, f: [13, 400] });
  const subH = Math.max(leftLines.length * 19, rightRows.length * 19);
  const headH = (subStart - headTop) + 12 + subH + 20;
  if (draw) {
    ctx.fillStyle = brand;
    ctx.fillRect(0, headTop, W, headH);
    if (logo) {
      ctx.save();
      roundRect(ctx, P, y + (topRowH - logoSize) / 2, logoSize, logoSize, 12);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.clip();
      const s = Math.min((logoSize - 8) / logo.naturalWidth, (logoSize - 8) / logo.naturalHeight);
      const lw = logo.naturalWidth * s, lh = logo.naturalHeight * s;
      ctx.drawImage(logo, P + (logoSize - lw) / 2, y + (topRowH - logoSize) / 2 + (logoSize - lh) / 2, lw, lh);
      ctx.restore();
    }
  }
  font(23, 700);
  nameLines.forEach((l, i) => text(l, nameX, nameY + i * 29, { color: "#ffffff" }));
  font(13);
  legalLines.forEach((l, i) => text(l, nameX, nameY + nameLines.length * 29 + i * 18, { color: "rgba(255,255,255,0.85)" }));
  if (draw) {
    ctx.fillStyle = "rgba(255,255,255,0.2)";
    ctx.fillRect(P, subStart, inner, 1);
  }
  font(13);
  leftLines.forEach((l, i) => text(l, P, subStart + 12 + i * 19, { color: "rgba(255,255,255,0.88)" }));
  rightRows.forEach((r, i) => {
    font(r.f[0], r.f[1]);
    text(r.t, W - P, subStart + 12 + i * 19, { color: i === 0 ? "#ffffff" : "rgba(255,255,255,0.88)", align: "right" });
  });
  y = headTop + headH;

  /* Bill details (2 columns) */
  const metaTop = y;
  const colW = (inner - 18) / 2;
  const cells = inv.meta || [];
  const rowHs = [];
  for (let i = 0; i < cells.length; i += 2) {
    let h = 0;
    for (const c of cells.slice(i, i + 2)) {
      font(15, 700);
      const tokenW = c.token ? (font(14, 700), ctx.measureText(`Token ${c.token}`).width + 16 + 8) : 0;
      font(15, 700);
      const lines = wrapText(ctx, c.value || "—", colW - tokenW);
      h = Math.max(h, 16 + lines.length * 21);
    }
    rowHs.push(h);
  }
  const metaH = 16 + rowHs.reduce((a, b) => a + b + 10, 0) + 6;
  if (draw) {
    ctx.fillStyle = soft;
    ctx.fillRect(0, metaTop, W, metaH);
    ctx.fillStyle = "#e3e8ee";
    ctx.fillRect(0, metaTop + metaH - 1, W, 1);
  }
  let my = metaTop + 16;
  for (let i = 0, r = 0; i < cells.length; i += 2, r += 1) {
    cells.slice(i, i + 2).forEach((c, k) => {
      const x = P + k * (colW + 18);
      font(11, 600);
      text(String(c.label || "").toUpperCase(), x, my, { color: muted });
      let vx = x;
      if (c.token) {
        font(14, 700);
        const tw = ctx.measureText(`Token ${c.token}`).width + 16;
        if (draw) {
          roundRect(ctx, x, my + 15, tw, 22, 6);
          ctx.fillStyle = brand;
          ctx.fill();
        }
        text(`Token ${c.token}`, x + 8, my + 18, { color: "#ffffff" });
        vx = x + tw + 8;
      }
      font(15, 700);
      wrapText(ctx, c.value || (c.token ? "" : "—"), colW - (vx - x)).forEach((l, j) => text(l, vx, my + 17 + j * 21));
    });
    my += rowHs[r] + 10;
  }
  y = metaTop + metaH;

  /* Order note */
  if (inv.note) {
    y += 14;
    font(13);
    for (const l of wrapText(ctx, `Note: ${inv.note}`, inner)) { text(l, P, y, { color: muted }); y += 18; }
  }

  /* Items */
  y += 8;
  let lastCat = null;
  const qtyW = 40;
  for (const it of inv.items || []) {
    if (it.category && it.category !== lastCat) {
      y += 12;
      font(12, 700);
      text(it.category.toUpperCase(), P, y, { color: brand });
      y += 20;
      lastCat = it.category;
    }
    font(15, 700);
    const amountW = ctx.measureText(it.amount || "").width;
    const nameW = inner - qtyW - amountW - 14;
    const nl = wrapText(ctx, it.name, nameW);
    font(13);
    const dl = it.details ? wrapText(ctx, it.details, nameW) : [];
    const rowTop = y + 8;
    font(15);
    text(`${it.qty} ×`, P, rowTop, { color: muted });
    font(15, 600);
    nl.forEach((l, i) => text(l, P + qtyW, rowTop + i * 21));
    font(15, 700);
    text(it.amount || "", W - P, rowTop, { align: "right" });
    font(13);
    dl.forEach((l, i) => text(l, P + qtyW, rowTop + nl.length * 21 + 1 + i * 18, { color: muted }));
    y = rowTop + nl.length * 21 + dl.length * 18 + 9;
    if (draw) {
      ctx.strokeStyle = "#e3e8ee";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(P, y + 0.5);
      ctx.lineTo(W - P, y + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  /* Sums */
  y += 10;
  font(14);
  for (const s of inv.sums || []) {
    const valueW = ctx.measureText(s.value).width;
    const ll = wrapText(ctx, s.label, inner - valueW - 16);
    ll.forEach((l, i) => text(l, P, y + 4 + i * 20, { color: muted }));
    text(s.value, W - P, y + 4, { color: muted, align: "right" });
    y += 4 + ll.length * 20 + 4;
  }

  /* TOTAL bar */
  y += 10;
  const totalH = 64;
  if (draw) {
    roundRect(ctx, P, y, inner, totalH, 14);
    ctx.fillStyle = brand;
    ctx.fill();
  }
  font(14, 700);
  text("TOTAL", P + 18, y + 25, { color: "rgba(255,255,255,0.92)" });
  font(30, 700);
  text(inv.total || "", W - P - 18, y + 16, { color: "#ffffff", align: "right" });
  y += totalH;

  /* Payment status */
  if (inv.status) {
    y += 12;
    const sc = STATUS_COLORS[inv.status.kind] || STATUS_COLORS.due;
    const h = 46;
    if (draw) {
      roundRect(ctx, P, y, inner, h, 10);
      ctx.fillStyle = sc.bg;
      ctx.fill();
      ctx.strokeStyle = sc.border;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    font(15, 700);
    text(inv.status.label, P + 16, y + 14, { color: sc.ink });
    if (inv.status.detail) {
      font(13, 600);
      text(inv.status.detail, W - P - 16, y + 16, { color: sc.ink, align: "right" });
    }
    y += h;
  }
  for (const m of inv.marks || []) {
    y += 10;
    font(12, 700);
    text(`*** ${m.toUpperCase()} ***`, W / 2, y, { color: muted, align: "center" });
    y += 16;
  }

  /* Footer */
  y += 20;
  if (inv.footer) {
    font(15, 700);
    for (const l of wrapText(ctx, inv.footer, inner)) { text(l, W / 2, y, { align: "center" }); y += 21; }
  }
  if (inv.localThanks) {
    font(15, 500);
    for (const l of wrapText(ctx, inv.localThanks, inner)) { text(l, W / 2, y, { color: muted, align: "center" }); y += 22; }
  }
  if (inv.ref) {
    y += 6;
    font(12);
    text(inv.ref, W / 2, y, { color: muted, align: "center" });
    y += 16;
  }
  return y + 22;
}

/** The designed invoice picture (white background, 600 px wide at 2× for sharp phones). */
export async function invoiceCanvas(inv, { width = 600, scale = 2 } = {}) {
  const logo = await loadImage(inv.logoUrl);
  const measure = document.createElement("canvas").getContext("2d");
  const height = Math.ceil(paintInvoice(measure, inv, logo, width, false));
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  paintInvoice(ctx, inv, logo, width, true);
  return canvas;
}
