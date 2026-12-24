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
export async function receiptPdf(canvas) {
  const jpeg = new Uint8Array(await (await canvasBlob(canvas, "image/jpeg", 0.92)).arrayBuffer());
  const w = 226.77; // 80 mm in points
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
    .bs-pic{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:6px;max-height:300px;overflow:auto;display:flex;justify-content:center}
    .bs-pic img{width:100%;max-width:320px;height:auto}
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
  const canvas = receiptCanvas(bill.text);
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
      download(await receiptPdf(canvas), `${fileBase}.pdf`);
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
