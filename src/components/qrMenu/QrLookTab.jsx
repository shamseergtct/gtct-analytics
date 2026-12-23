import { useMemo, useRef, useState } from "react";
import { removeMenuPhoto, uploadMenuPhoto } from "../../utils/qrMenu.js";
import {
  DEFAULT_COLOR, MAX_POPULAR, ORDER_TYPES, digitsOnly, englishLangName, isDarkColor, isRtl, orderedCats,
} from "../../menu/menuShared.js";

/** QR Menu · Look: how the customer page looks, the shop title and contacts, and WhatsApp orders. */

const box = "rounded-xl border border-slate-800 bg-slate-950/40 p-4 flex flex-col gap-3";
const h = "text-sm font-semibold text-slate-100";
const hint = "text-xs text-slate-400";
const btn2 = "min-h-10 rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40";
const inp = "h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-100";
const COLORS = [
  { c: "#14532d", n: "Green" }, { c: "#9a3412", n: "Burnt orange" }, { c: "#1e3a8a", n: "Navy" },
  { c: "#7f1d1d", n: "Maroon" }, { c: "#1c1917", n: "Charcoal" }, { c: "#581c87", n: "Purple" },
];
const LAYOUT_OPTS = [
  { id: "list", label: "List", sub: "small photo beside" },
  { id: "grid", label: "Grid", sub: "big photo cards" },
  { id: "text", label: "Text only", sub: "compact, no photos" },
];
const TYPE_LABEL = { pickup: "Pickup", delivery: "Delivery", table: "At the table" };

function LayoutPic({ id }) {
  const f = "#475569";
  return (
    <svg width="96" height="60" viewBox="0 0 96 60" aria-hidden="true"><g fill={f}>
      {id === "list" ? (<><rect x="4" y="6" width="54" height="6" rx="2" /><rect x="4" y="15" width="34" height="4" rx="2" /><rect x="72" y="4" width="20" height="18" rx="4" /><rect x="4" y="32" width="54" height="6" rx="2" /><rect x="4" y="41" width="34" height="4" rx="2" /><rect x="72" y="30" width="20" height="18" rx="4" /></>) : null}
      {id === "grid" ? (<><rect x="4" y="4" width="42" height="34" rx="5" /><rect x="50" y="4" width="42" height="34" rx="5" /><rect x="4" y="42" width="30" height="5" rx="2" /><rect x="50" y="42" width="30" height="5" rx="2" /></>) : null}
      {id === "text" ? (<><rect x="4" y="6" width="50" height="5" rx="2" /><rect x="76" y="6" width="16" height="5" rx="2" /><rect x="4" y="20" width="44" height="5" rx="2" /><rect x="76" y="20" width="16" height="5" rx="2" /><rect x="4" y="34" width="56" height="5" rx="2" /><rect x="76" y="34" width="16" height="5" rx="2" /><rect x="4" y="48" width="40" height="5" rx="2" /><rect x="76" y="48" width="16" height="5" rx="2" /></>) : null}
    </g></svg>
  );
}

export default function QrLookTab({ clientId, settings, posMenu, patch, save, onError, onNote, busy, previewUrl }) {
  const look = settings.look || {};
  const shop = look.shop || {};
  const order = look.order || {};
  const langs = ["en", ...(settings.langs || [])];
  const color = isDarkColor(look.color) ? look.color : DEFAULT_COLOR;
  const [working, setWorking] = useState("");
  const [popQ, setPopQ] = useState("");
  const [lightWarn, setLightWarn] = useState(false);
  const logoRef = useRef(null);
  const coverRef = useRef(null);

  const setLook = (fn) => patch((s) => ({ ...s, look: fn(s.look || {}) }));
  const setShop = (k, v) => setLook((l) => ({ ...l, shop: { ...(l.shop || {}), [k]: v } }));
  const setShopLang = (k, lang, v) => setLook((l) => ({ ...l, shop: { ...(l.shop || {}), [k]: { ...(l.shop?.[k] || {}), [lang]: v } } }));
  const setOrder = (k, v) => setLook((l) => ({ ...l, order: { on: false, types: ["pickup"], itemNote: true, ...(l.order || {}), [k]: v } }));

  const pickColor = (c) => {
    if (!isDarkColor(c)) { setLightWarn(true); return; }
    setLightWarn(false);
    setLook((l) => ({ ...l, color: c }));
  };

  const cats = useMemo(() => orderedCats(posMenu?.cats || [], look.catOrder), [posMenu, look.catOrder]);
  const move = (i, d) => {
    const ids = cats.map((c) => c.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setLook((l) => ({ ...l, catOrder: ids }));
  };

  const items = useMemo(() => posMenu?.items || [], [posMenu]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const popular = (look.popular || []).filter((id) => byId.has(id));
  const needle = popQ.trim().toLowerCase();
  const matches = needle ? items.filter((i) => !popular.includes(i.id) && `${i.n} ${i.k || ""}`.toLowerCase().includes(needle)).slice(0, 6) : [];
  const addPopular = (id) => { setLook((l) => ({ ...l, popular: [...(l.popular || []).filter((x) => byId.has(x)), id].slice(0, MAX_POPULAR) })); setPopQ(""); };
  const removePopular = (id) => setLook((l) => ({ ...l, popular: (l.popular || []).filter((x) => x !== id) }));

  const setImage = async (kind, file) => {
    if (!file) return;
    setWorking(kind);
    onError("");
    const old = look[kind] || "";
    let url = "";
    try {
      url = await uploadMenuPhoto(clientId, kind, file, kind === "logo" ? 320 : 1200);
      const next = { ...settings, look: { ...look, [kind]: url } };
      patch(() => next);
      if (await save(next)) { if (old) void removeMenuPhoto(old); onNote(kind === "logo" ? "Logo saved." : "Cover photo saved."); }
      else void removeMenuPhoto(url);
    } catch (e) {
      onError(e?.message || "Could not upload the picture.");
      if (url) void removeMenuPhoto(url);
    } finally {
      setWorking("");
      if (logoRef.current) logoRef.current.value = "";
      if (coverRef.current) coverRef.current.value = "";
    }
  };
  const removeImage = async (kind) => {
    const old = look[kind];
    if (!old) return;
    setWorking(kind);
    const next = { ...settings, look: { ...look, [kind]: "" } };
    patch(() => next);
    if (await save(next)) { void removeMenuPhoto(old); onNote(kind === "logo" ? "Logo removed." : "Cover photo removed."); }
    setWorking("");
  };

  const types = Array.isArray(order.types) && order.types.length ? order.types : ["pickup"];
  const toggleType = (t) => {
    const set = new Set(types);
    if (set.has(t)) set.delete(t); else set.add(t);
    setOrder("types", ORDER_TYPES.filter((x) => set.has(x)));
  };
  const waOk = digitsOnly(shop.whatsapp).length >= 7;

  return (
    <div className="flex flex-col gap-4">
      {previewUrl ? (
        <a href={previewUrl} target="_blank" rel="noreferrer" className="self-start text-sm text-sky-300 hover:text-sky-200">Preview the customer page</a>
      ) : <p className={hint}>Save with the menu page on to preview it.</p>}

      <div className={box}>
        <div className={h}>Layout style</div>
        <div role="radiogroup" aria-label="Layout style" className="grid gap-2 sm:grid-cols-3">
          {LAYOUT_OPTS.map((o) => {
            const on = (look.layout || "list") === o.id;
            return (
              <button key={o.id} type="button" role="radio" aria-checked={on} onClick={() => setLook((l) => ({ ...l, layout: o.id }))}
                className={`flex flex-col items-center gap-2 rounded-xl border bg-slate-950 p-3 text-sm ${on ? "border-2 border-slate-100 text-slate-50" : "border-slate-700 text-slate-300"}`}>
                <LayoutPic id={o.id} />
                <span><b>{o.label}</b> · {o.sub}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className={box}>
          <div className={h}>Shop colour</div>
          <div className="flex flex-wrap items-center gap-2">
            {COLORS.map((c) => (
              <button key={c.c} type="button" aria-label={c.n} aria-pressed={color === c.c} onClick={() => pickColor(c.c)}
                className={`h-11 w-11 rounded-full border-2 ${color === c.c ? "border-slate-50" : "border-transparent"}`} style={{ background: c.c }} />
            ))}
            <label className="flex items-center gap-2 text-sm text-slate-400">Other
              <input type="color" value={color} onChange={(e) => pickColor(e.target.value)} aria-label="Pick any colour" className="h-11 w-11 cursor-pointer border-0 bg-transparent p-0" />
            </label>
          </div>
          {lightWarn ? <p className="text-xs text-amber-300">That colour is too light: white text on it would be hard to read. Pick a darker one.</p> : null}
          <span className={hint}>Header, buttons and the table card use it.</span>
        </div>

        <div className={box}>
          <div className={h}>Logo and cover photo <span className="font-normal text-slate-400">(optional)</span></div>
          <div className="flex items-center gap-3">
            {look.logo ? <img src={look.logo} alt="Logo" className="h-16 w-16 flex-none rounded-xl bg-white object-contain" />
              : <div className="flex h-16 w-16 flex-none items-center justify-center rounded-xl bg-slate-800 text-xs text-slate-400">Logo</div>}
            {look.cover ? <img src={look.cover} alt="Cover" className="h-16 min-w-0 flex-1 rounded-xl object-cover" />
              : <div className="flex h-16 min-w-0 flex-1 items-center justify-center rounded-xl bg-slate-800 text-xs text-slate-400">Cover photo</div>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn2} disabled={!!working || busy} onClick={() => logoRef.current?.click()}>{working === "logo" ? "Saving…" : look.logo ? "Change logo" : "Add logo"}</button>
            <button type="button" className={btn2} disabled={!!working || busy} onClick={() => coverRef.current?.click()}>{working === "cover" ? "Saving…" : look.cover ? "Change cover" : "Add cover"}</button>
            {look.logo ? <button type="button" className="min-h-10 rounded-lg px-3 text-sm text-red-300 hover:bg-red-950/40" disabled={!!working} onClick={() => void removeImage("logo")}>Remove logo</button> : null}
            {look.cover ? <button type="button" className="min-h-10 rounded-lg px-3 text-sm text-red-300 hover:bg-red-950/40" disabled={!!working} onClick={() => void removeImage("cover")}>Remove cover</button> : null}
          </div>
          <span className={hint}>Saved straight away. Made small automatically.</span>
          <input ref={logoRef} type="file" accept="image/*" className="hidden" onChange={(e) => void setImage("logo", e.target.files?.[0])} />
          <input ref={coverRef} type="file" accept="image/*" className="hidden" onChange={(e) => void setImage("cover", e.target.files?.[0])} />
        </div>
      </div>

      <div className={box}>
        <div className={h}>Shop name and tagline <span className="font-normal text-slate-400">(one per menu language; empty = English shows)</span></div>
        {langs.map((l) => (
          <div key={l} className="grid gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor={`sn-${l}`} className={hint}>Name · {englishLangName(l)}</label>
              <input id={`sn-${l}`} className={inp} value={shop.name?.[l] || ""} maxLength={80} dir={isRtl(l) ? "rtl" : "ltr"} lang={l}
                placeholder={l === "en" ? "Shop name as customers know it" : "Shows English until filled"} onChange={(e) => setShopLang("name", l, e.target.value)} />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={`tg-${l}`} className={hint}>Tagline · {englishLangName(l)}</label>
              <input id={`tg-${l}`} className={inp} value={shop.tagline?.[l] || ""} maxLength={80} dir={isRtl(l) ? "rtl" : "ltr"} lang={l}
                placeholder={l === "en" ? "e.g. Shawarma · Broasted · Fresh juices" : "Shows English until filled"} onChange={(e) => setShopLang("tagline", l, e.target.value)} />
            </div>
          </div>
        ))}
      </div>

      <div className={box}>
        <div className={h}>Contact details <span className="font-normal text-slate-400">(all optional · shown to customers)</span></div>
        <div className="grid gap-2 sm:grid-cols-2">
          {[
            ["phone", "Shop phone", "+973 …", "tel"],
            ["whatsapp", "WhatsApp number", "+973 …", "tel"],
            ["map", "Google Maps link", "https://maps.app.goo.gl/…", "url"],
            ["instagram", "Instagram", "@shopname", "text"],
            ["hours", "Opening hours", "e.g. Every day 11:00 – 01:00", "text"],
            ["address", "Address", "e.g. Road 1234, Block 567, Manama", "text"],
          ].map(([k, label, ph, type]) => (
            <div key={k} className="flex flex-col gap-1">
              <label htmlFor={`sh-${k}`} className={hint}>{label}</label>
              <input id={`sh-${k}`} type={type} className={inp} value={shop[k] || ""} placeholder={ph} maxLength={k === "map" ? 600 : 160}
                onChange={(e) => setShop(k, e.target.value)} />
            </div>
          ))}
        </div>
        {shop.map && !/^https:\/\//i.test(shop.map) ? <p className="text-xs text-amber-300">The map link must start with https://</p> : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className={box}>
          <div className={h}>Category order</div>
          {!cats.length ? <p className={hint}>Shown once the POS has sent its menu.</p> : (
            <ol className="flex flex-col gap-1.5">
              {cats.map((c, i) => (
                <li key={c.id} className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-800 bg-slate-950 pl-3 pr-1.5 text-sm text-slate-100">
                  <span className="flex-1">{c.n}</span>
                  <button type="button" className="h-9 w-9 rounded-lg border border-slate-700 disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${c.n} up`}>↑</button>
                  <button type="button" className="h-9 w-9 rounded-lg border border-slate-700 disabled:opacity-30" disabled={i === cats.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${c.n} down`}>↓</button>
                </li>
              ))}
            </ol>
          )}
          {look.catOrder?.length ? <button type="button" className={`${btn2} self-start`} onClick={() => setLook((l) => ({ ...l, catOrder: [] }))}>Back to POS order</button> : null}
        </div>

        <div className={box}>
          <div className={h}>Popular items <span className="font-normal text-slate-400">(up to {MAX_POPULAR}, shown first)</span></div>
          {popular.length ? (
            <ul className="flex flex-col gap-1.5">
              {popular.map((id) => (
                <li key={id} className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-800 bg-slate-950 pl-3 pr-1.5 text-sm text-slate-100">
                  <span className="flex-1">{byId.get(id)?.n}</span>
                  <button type="button" className="h-9 w-9 rounded-lg border border-slate-700" onClick={() => removePopular(id)} aria-label={`Remove ${byId.get(id)?.n}`}>×</button>
                </li>
              ))}
            </ul>
          ) : <p className={hint}>None chosen = no Popular row.</p>}
          {popular.length < MAX_POPULAR && items.length ? (
            <div className="flex flex-col gap-1">
              <input aria-label="Add a popular item" value={popQ} onChange={(e) => setPopQ(e.target.value)} placeholder="+ Add an item (search)"
                className="h-10 rounded-lg border border-dashed border-slate-600 bg-slate-950 px-3 text-sm text-slate-100" />
              {matches.map((m) => (
                <button key={m.id} type="button" onClick={() => addPopular(m.id)} className="min-h-10 rounded-lg px-3 text-left text-sm text-slate-200 hover:bg-slate-800">
                  + {m.n} {m.k ? <span className="text-xs text-slate-500">{m.k}</span> : null}
                </button>
              ))}
            </div>
          ) : null}
          <span className={hint}>Sold-out items hide from the row by themselves.</span>
        </div>
      </div>

      <div className={box}>
        <div className={h}>Orders on WhatsApp</div>
        <label className="flex items-center gap-2 text-sm text-slate-100">
          <input type="checkbox" className="h-5 w-5" checked={Boolean(order.on)} onChange={(e) => setOrder("on", e.target.checked)} />
          Customers can build a basket and send the order on WhatsApp
        </label>
        {order.on && !waOk ? <p className="text-xs text-amber-300">Add the WhatsApp number above, or customers will not see the basket.</p> : null}
        <div className="flex flex-wrap items-center gap-4 text-sm text-slate-200">
          <span className={hint}>Order types:</span>
          {ORDER_TYPES.map((t) => (
            <label key={t} className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4" checked={types.includes(t)} disabled={types.length === 1 && types.includes(t)} onChange={() => toggleType(t)} />
              {TYPE_LABEL[t]}
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-200">
          <input type="checkbox" className="h-4 w-4" checked={order.itemNote !== false} onChange={(e) => setOrder("itemNote", e.target.checked)} />
          Preparation note on each item
        </label>
        <span className={hint}>The message comes in English with the POS names and codes, so staff can bill it in the POS. Orders are not entered in the POS by themselves.</span>
      </div>
      <p className={hint}>Look settings are saved with the Save button at the top (logo and cover save straight away).</p>
    </div>
  );
}
