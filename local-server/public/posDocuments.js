/**
 * 📄 Send document (Menu → Office, Admin / Cashier): scan or attach a bill or
 * statement for the GTCT office. Saved on this PC first and uploaded when the
 * internet is there; the office works it in GTCT Analytics → Documents.
 */
import { photoPicker } from "./photoPages.js?v=2";

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

const TYPES = [["PURCHASE", "Purchase bill"], ["EXPENSE", "Expense"], ["BANK", "Bank statement"], ["SALARY", "Salary"], ["OTHER", "Other"]];
const STATUS = {
  UPLOADING: ["Waiting to upload", "wait"], WAITING: ["With the office", "wait"], QUERY: ["Question", "q"],
  ENTERED: ["Entered", "done"], NOT_NEEDED: ["Not needed", "off"],
};

const CSS = `
.pd-dlg{border:0;outline:none;border-radius:16px;padding:0;max-width:560px;width:calc(100vw - 24px);box-shadow:0 18px 50px rgba(0,0,0,.25);font:inherit}
.pd-dlg::backdrop{background:rgba(15,23,42,.45)}
.pd-body{padding:1.1rem 1.2rem 1rem;max-height:calc(100vh - 40px);overflow:auto}
.pd-head{display:flex;justify-content:space-between;align-items:center;gap:8px}
.pd-head h3{margin:0;font-size:1.15rem}
.pd-pick{display:grid;grid-template-columns:1fr 1fr;gap:.6rem;margin:.8rem 0}
.pd-pick button{min-height:64px;font-size:1.05rem;font-weight:700}
.pd-pages{display:flex;flex-wrap:wrap;gap:.5rem;margin:.2rem 0 .6rem}
.pd-page{position:relative;width:72px;height:92px;border-radius:8px;border:1px solid #cbd5e1;overflow:hidden;background:#f8fafc;display:flex;align-items:center;justify-content:center;font-size:.72rem;text-align:center}
.pd-page img{width:100%;height:100%;object-fit:cover}
.pd-page button{position:absolute;top:2px;right:2px;min-height:0;padding:0 6px;border-radius:6px;background:rgba(0,0,0,.65);color:#fff;border:0;font-size:.8rem}
.pd-types{display:flex;flex-wrap:wrap;gap:.4rem;margin:.4rem 0}
.pd-types button{min-height:38px;padding:0 .8rem;border-radius:10px}
.pd-types button.on{background:#0c447c;color:#fff;border-color:#0c447c}
.pd-note{width:100%;min-height:44px;border-radius:10px;border:1px solid #cbd5e1;padding:0 .6rem;font:inherit;margin:.4rem 0 .6rem;box-sizing:border-box}
.pd-msg{margin:.5rem 0 0;font-size:.92rem}
.pd-msg.ok{color:#27500a}.pd-msg.err{color:#a32d2d}
.pd-list{list-style:none;margin:.6rem 0 0;padding:0;border-top:1px solid #e2e8f0}
.pd-list li{padding:.55rem .1rem;border-bottom:1px solid #f1f5f9;font-size:.92rem}
.pd-row{display:flex;justify-content:space-between;gap:10px;align-items:center}
.pd-sub{color:#64748b;font-size:.8rem}
.pd-tag{font-size:.78rem;font-weight:700;padding:2px 8px;border-radius:99px;white-space:nowrap}
.pd-tag.wait{background:#faeeda;color:#633806}.pd-tag.done{background:#eaf3de;color:#27500a}
.pd-tag.q{background:#e6f1fb;color:#0c447c}.pd-tag.off{background:#f1f5f9;color:#475569}
.pd-q{margin:.4rem 0 0;padding:.5rem .6rem;border-radius:10px;background:#e6f1fb;color:#0c447c;font-size:.9rem}
.pd-ans{display:flex;gap:.4rem;margin-top:.4rem}
.pd-ans input{flex:1;min-height:40px;border-radius:10px;border:1px solid #cbd5e1;padding:0 .6rem;font:inherit}
.pd-send{position:sticky;bottom:-1rem;margin:0 -1.2rem;padding:.6rem 1.2rem .8rem;background:#fff;border-top:1px solid #e2e8f0;z-index:2}
@media (max-width:600px){
  .pd-dlg{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;margin:0;border-radius:0}
  .pd-body{max-height:100dvh;height:100dvh;box-sizing:border-box;padding:.8rem .9rem 1rem}
  .pd-send{margin:0 -.9rem;padding:.6rem .9rem calc(.8rem + env(safe-area-inset-bottom))}
  .pd-types{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
}
.pd-page{cursor:pointer}
.pd-page .pd-x{top:3px;right:3px;width:26px;height:26px;padding:0;font-size:.95rem;line-height:26px}
.pd-page .pd-kb{position:absolute;left:0;right:0;bottom:0;background:rgba(15,23,42,.7);color:#fff;font-size:.68rem;padding:1px 0}
.pd-total{margin:-.2rem 0 .5rem;font-size:.82rem;color:#64748b}
.pd-ed-top{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:.6rem}
.pd-ed-top h3{margin:0;font-size:1.05rem}
.pd-stage{position:relative;display:flex;justify-content:center;background:#0f172a;border-radius:12px;padding:14px;touch-action:none;user-select:none}
.pd-stage canvas{max-width:100%;display:block}
.pd-tools{display:flex;flex-wrap:wrap;gap:.4rem;margin:.6rem 0}
.pd-tools button{min-height:40px;padding:0 .8rem;border-radius:10px}
.pd-filters{display:flex;flex-wrap:wrap;gap:.4rem;margin:.2rem 0 .5rem}
.pd-filters button{min-height:40px;padding:0 .8rem;border-radius:10px}
.pd-filters button.on{background:#0c447c;color:#fff;border-color:#0c447c}
.pd-size{font-size:.85rem;color:#475569;margin:.2rem 0 .6rem}`;

const fmt = (ms) => (ms ? new Date(ms).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

export async function openPosDocuments({ api }) {
  if (!document.getElementById("pd-css")) {
    const s = document.createElement("style");
    s.id = "pd-css";
    s.textContent = CSS;
    document.head.append(s);
  }
  let dlg = document.getElementById("pd-dlg");
  if (!dlg) {
    dlg = el("dialog", "pd-dlg");
    dlg.id = "pd-dlg";
    document.body.append(dlg);
  }
  const body = el("div", "pd-body");
  dlg.replaceChildren(body);
  if (!dlg.open) dlg.showModal();

  let type = "PURCHASE";
  let busy = false;

  const head = el("div", "pd-head");
  head.append(el("h3", "", "📄 Send document to office"));
  const x = el("button", "btn ghost", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Close");
  x.addEventListener("click", () => dlg.close());
  head.append(x);

  const scanIn = el("input");
  scanIn.type = "file";
  scanIn.accept = "image/*";
  scanIn.setAttribute("capture", "environment");
  scanIn.hidden = true;
  const fileIn = el("input");
  fileIn.type = "file";
  fileIn.accept = "image/*,application/pdf";
  fileIn.multiple = true;
  fileIn.hidden = true;
  const pick = el("div", "pd-pick");
  const scanBtn = el("button", "btn", "📷 Scan");
  scanBtn.type = "button";
  scanBtn.addEventListener("click", () => scanIn.click());
  const fileBtn = el("button", "btn", "📎 Choose file");
  fileBtn.type = "button";
  fileBtn.addEventListener("click", () => fileIn.click());
  pick.append(scanBtn, fileBtn, scanIn, fileIn);

  const pagesBox = el("div", "pd-pages");
  const types = el("div", "pd-types");
  const note = el("input", "pd-note");
  note.placeholder = "Note: paid cash, supplier name…";
  note.maxLength = 500;
  const send = el("button", "btn primary", "Send to office");
  send.type = "button";
  send.style.minHeight = "48px";
  send.style.width = "100%";
  const msg = el("p", "pd-msg", "");
  const listHead = el("p", "pd-sub", "Documents");
  listHead.style.margin = "1rem 0 0";
  const list = el("ul", "pd-list");

  // Note + Send stay in reach at the bottom while the list scrolls.
  const footer = el("div", "pd-send");
  footer.append(note, send, msg);
  body.append(head, pick, pagesBox, types, footer, listHead, list);

  function paintTypes() {
    types.replaceChildren(...TYPES.map(([v, label]) => {
      const b = el("button", `btn ghost${v === type ? " on" : ""}`, label);
      b.type = "button";
      b.addEventListener("click", () => { type = v; paintTypes(); });
      return b;
    }));
  }
  const total = el("p", "pd-total", "");
  pagesBox.after(total);
  // Thumbnails, tap to crop / rotate / retake / filter, compression: shared with Pay out (photoPages.js).
  const picker = photoPicker({ inputs: [scanIn, fileIn], box: pagesBox, summary: total, onChange: () => { msg.textContent = ""; } });

  send.addEventListener("click", async () => {
    if (busy) return;
    if (!picker.pages.length) { msg.className = "pd-msg err"; msg.textContent = "Scan or choose at least one page first."; return; }
    busy = true;
    send.disabled = true;
    msg.className = "pd-msg";
    try {
      send.textContent = "Preparing pages…";
      const out = await picker.upload(); // already rotated / cropped / filtered / compressed
      send.textContent = "Saving…";
      const res = await api("/v1/documents", { method: "POST", body: JSON.stringify({ type, note: note.value, pages: out }) });
      if (!res.ok) throw new Error(res.json?.error || "Could not save the document.");
      picker.clear();
      note.value = "";
      msg.className = "pd-msg ok";
      msg.textContent = "Saved. It goes to the office now (or as soon as the internet is back).";
      setTimeout(() => void paintList(), 2500);
    } catch (err) {
      msg.className = "pd-msg err";
      msg.textContent = err?.message || "Could not send.";
    } finally {
      busy = false;
      send.disabled = false;
      send.textContent = "Send to office";
    }
  });

  async function paintList() {
    list.replaceChildren(el("li", "pd-sub", "Loading…"));
    const res = await api("/v1/documents");
    const data = res.ok ? res.json || {} : {};
    const docs = data.docs || [];
    list.replaceChildren();
    if (data.cloudError) list.append(el("li", "pd-sub", `Office list not available: ${data.cloudError}`));
    if (!docs.length && !data.cloudError) list.append(el("li", "pd-sub", "No documents in the last 2 months."));
    for (const d of docs) {
      const li = el("li");
      const row = el("div", "pd-row");
      const left = el("div");
      left.append(el("div", "", `${(TYPES.find(([v]) => v === d.type) || [, "Document"])[1]} · ${d.pages} page${d.pages === 1 ? "" : "s"}`));
      left.append(el("div", "pd-sub", [fmt(d.createdAt), d.createdByName, d.note && `“${d.note}”`,
        d.status === "ENTERED" && d.doneAmount != null ? `entered ${d.doneAmount}` : "", d.lastError && `last try: ${d.lastError}`].filter(Boolean).join(" · ")));
      const [label, cls] = STATUS[d.status] || [d.status, "off"];
      row.append(left, el("span", `pd-tag ${cls}`, label));
      li.append(row);
      if (d.status === "QUERY" && d.question) {
        li.append(el("div", "pd-q", `Office asks: ${d.question}`));
        const ans = el("div", "pd-ans");
        const input = el("input");
        input.placeholder = "Your answer";
        input.maxLength = 500;
        const b = el("button", "btn primary", "Send");
        b.type = "button";
        b.addEventListener("click", async () => {
          if (!input.value.trim()) return;
          b.disabled = true;
          const r = await api(`/v1/documents/${encodeURIComponent(d.id)}/reply`, { method: "POST", body: JSON.stringify({ text: input.value }) });
          b.disabled = false;
          if (r.ok) void paintList();
          else { msg.className = "pd-msg err"; msg.textContent = r.json?.error || "Could not send the answer."; }
        });
        ans.append(input, b);
        li.append(ans);
      } else if (d.reply) {
        li.append(el("div", "pd-sub", `Your answer: ${d.reply}`));
      }
      list.append(li);
    }
  }

  paintTypes();
  await paintList();
}
