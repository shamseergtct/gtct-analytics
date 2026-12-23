import { useEffect, useState } from "react";
import { MENU_HOST, cleanSlug, menuUrl } from "../../utils/qrMenu.js";
import { catName, lookOf, nativeLangName, shopName, words } from "../../menu/menuShared.js";

const box = "rounded-xl border border-slate-800 bg-slate-950/40 p-4";
const btn2 = "min-h-11 rounded-lg border border-slate-700 px-4 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40";

async function qrDataUrl(text, width = 640) {
  const QRCode = (await import("qrcode")).default;
  return QRCode.toDataURL(text, { margin: 1, width, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } });
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** A6 table card: shop name, QR, "Scan for the menu" in each language, the link. */
function printCard({ shopName, slug, qr, langs, color }) {
  const lines = ["en", ...langs].map((l) => `<p class="scan" lang="${l}">${escapeHtml(words(l).scan)}</p>`).join("");
  const w = window.open("", "_blank", "width=480,height=700");
  if (!w) return false;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(shopName)} · QR menu</title>
<style>@page{size:A6;margin:0}*{box-sizing:border-box}body{margin:0;font-family:system-ui,"Segoe UI",Roboto,"Noto Sans","Noto Sans Arabic",sans-serif;color:#1c1917}
.card{width:105mm;height:148mm;padding:9mm 8mm;display:flex;flex-direction:column;align-items:center;justify-content:space-between;text-align:center}
h1{margin:0;font-size:22pt;color:${color}}.qr{width:66mm;height:66mm}.scan{margin:1.2mm 0;font-size:12pt;font-weight:600}.url{font-size:10pt;color:#44403c}</style>
</head><body><div class="card"><h1>${escapeHtml(shopName)}</h1><img class="qr" src="${qr}" alt="QR code"><div>${lines}</div>
<p class="url">${escapeHtml(MENU_HOST)}/m/${escapeHtml(slug)}</p></div>
<script>window.onload=function(){setTimeout(function(){window.print()},200)}</script></body></html>`);
  w.document.close();
  return true;
}

export default function QrLinkTab({ settings, savedSlug, posMenu, posMenuAt, menuInfo, shopName: shopTitle, patch, dirty }) {
  const [qrState, setQrState] = useState({ url: "", data: "" });
  const [copied, setCopied] = useState(false);
  const url = savedSlug ? menuUrl(savedSlug) : "";
  const qr = qrState.url === url ? qrState.data : "";

  useEffect(() => {
    let live = true;
    if (url) qrDataUrl(url).then((data) => { if (live) setQrState({ url, data }); }).catch(() => {});
    return () => { live = false; };
  }, [url]);

  const hidden = new Set(settings.hiddenCats || []);
  const toggleCat = (id) => patch((s) => {
    const h = new Set(s.hiddenCats || []);
    if (h.has(id)) h.delete(id); else h.add(id);
    return { ...s, hiddenCats: [...h] };
  });
  const slugChanged = settings.slug !== savedSlug;

  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* no clipboard */ }
  };
  const download = async () => {
    const big = await qrDataUrl(url, 1200);
    const a = document.createElement("a");
    a.href = big;
    a.download = `menu-qr-${savedSlug}.png`;
    a.click();
  };

  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <div className="flex flex-none flex-col items-center gap-2 rounded-2xl bg-slate-50 p-4 lg:w-60">
        {qr ? <img src={qr} alt={`QR code for ${url}`} className="h-48 w-48" /> : (
          <div className="flex h-48 w-48 items-center justify-center rounded-lg border-2 border-dashed border-slate-400 p-3 text-center text-sm text-slate-600">
            {savedSlug ? "Making the QR…" : "Set a link and save to get the QR code"}
          </div>
        )}
        {savedSlug ? <span className="text-sm font-semibold text-slate-700">{MENU_HOST}/m/{savedSlug}</span> : null}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <div className={`${box} flex flex-col gap-3`}>
          <label className="flex items-center gap-3 text-sm text-slate-100">
            <input type="checkbox" className="h-5 w-5" checked={Boolean(settings.enabled)} disabled={!settings.slug}
              onChange={(e) => patch((s) => ({ ...s, enabled: e.target.checked }))} />
            Menu page on {!settings.slug ? <span className="text-slate-400">(set a link first)</span> : null}
          </label>
          <div className="flex flex-col gap-1">
            <label htmlFor="qr-slug" className="text-sm text-slate-400">Menu link</label>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-slate-300">{MENU_HOST}/m/</span>
              <input id="qr-slug" value={settings.slug || ""} maxLength={30}
                onChange={(e) => patch((s) => ({ ...s, slug: cleanSlug(e.target.value) }))}
                className="h-11 w-40 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm uppercase text-slate-100" placeholder="ABQ" />
            </div>
            {slugChanged && savedSlug ? (
              <span className="text-xs text-amber-300">Changing the link stops QR cards already printed with {savedSlug}.</span>
            ) : null}
          </div>
        </div>

        <div className={`${box} grid gap-2 text-sm sm:grid-cols-2`}>
          <div className="flex justify-between gap-3"><span className="text-slate-400">Last menu from the POS</span>
            <span className="text-slate-100">{posMenuAt ? new Date(posMenuAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}</span></div>
          <div className="flex justify-between gap-3"><span className="text-slate-400">Items shown</span>
            <span className="text-slate-100">{menuInfo ? `${menuInfo.items} in ${menuInfo.cats} categories` : "—"}</span></div>
          <div className="flex justify-between gap-3"><span className="text-slate-400">Not available today</span>
            <span className="text-slate-100">{menuInfo ? menuInfo.soldOut : "—"}</span></div>
          <div className="flex justify-between gap-3"><span className="text-slate-400">Languages</span>
            <span className="text-slate-100">{["en", ...(settings.langs || [])].map(nativeLangName).join(", ")}</span></div>
        </div>

        {posMenu?.cats?.length ? (
          <div className={`${box} flex flex-col gap-2`}>
            <div className="text-sm font-semibold text-slate-100">Categories on the page <span className="font-normal text-slate-400">(tap to hide or show)</span></div>
            <div className="flex flex-wrap gap-2">
              {posMenu.cats.map((c) => {
                const off = hidden.has(c.id);
                return (
                  <button key={c.id} type="button" aria-pressed={!off} onClick={() => toggleCat(c.id)}
                    className={`min-h-11 rounded-full px-4 text-sm ${off ? "bg-slate-800 text-slate-400 line-through" : "bg-emerald-950 text-emerald-300"}`}>
                    {off ? "" : "✓ "}{catName(settings, "en", c)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!qr || dirty} onClick={() => printCard({ shopName: shopName({ ...settings, shopName: shopTitle }, "en"), slug: savedSlug, qr, langs: settings.langs || [], color: lookOf(settings).color })}
            className="min-h-11 rounded-lg bg-slate-50 px-4 text-sm font-semibold text-slate-950 disabled:opacity-40">Print table card</button>
          <button type="button" disabled={!qr} onClick={() => void download()} className={btn2}>Download QR (PNG)</button>
          <button type="button" disabled={!url} onClick={() => void copy()} className={btn2}>{copied ? "Copied" : "Copy link"}</button>
          {url && settings.enabled && !dirty ? (
            <a href={url.replace(`https://${MENU_HOST}`, window.location.origin)} target="_blank" rel="noreferrer"
              className="inline-flex min-h-11 items-center px-2 text-sm text-sky-300 hover:text-sky-200">Open the menu page</a>
          ) : null}
        </div>
        {dirty ? <p className="text-xs text-slate-400">Save first to print or open the page.</p> : null}
      </div>
    </div>
  );
}
