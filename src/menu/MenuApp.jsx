import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  catName, formatPrice, fromPrice, instagramLink, isRtl, itemInfo, itemName, lineKey, lookOf, nativeLangName,
  orderMessage, orderTypes, orderedCats, orderingOn, pickLang, safeUrl, shopName, shopSubName, shopTagline,
  sizeName, subName, telLink, waLink, words,
} from "./menuShared.js";

/** Customer menu page (gtctdaily.com/m/<CODE>). Read-only: one document per visit. Basket stays on the phone. */

function readStore(key) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}
function writeStore(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}

function Price({ cents, dec }) {
  return <bdi className="price">{formatPrice(cents, dec)}</bdi>;
}

function initials(name) {
  return String(name || "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
}

const EMPTY_FORM = { type: "", name: "", table: "", address: "", note: "" };

export default function MenuApp({ slug, load }) {
  const [data, setData] = useState(undefined); // undefined = loading, null = not available
  const [lang, setLang] = useState("en");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(null); // item
  const [langOpen, setLangOpen] = useState(false);
  const [basketOpen, setBasketOpen] = useState(false);
  const [lines, setLines] = useState([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [toast, setToast] = useState("");
  const [subSel, setSubSel] = useState({}); // catId → subId ("" = All)
  const storeKey = `gtctMenuBasket:${slug}`;

  useEffect(() => {
    let live = true;
    load().then((d) => {
      if (!live) return;
      const ok = d && d.enabled === true && d.menu && Array.isArray(d.menu.items);
      setData(ok ? d : null);
      if (!ok) return;
      const langs = Array.isArray(d.langs) ? d.langs : [];
      const saved = readStore(`gtctMenuLang:${slug}`);
      setLang(saved && (saved === "en" || langs.includes(saved)) ? saved : pickLang(navigator.languages || [navigator.language], langs));
      const b = readStore(storeKey);
      if (b && Array.isArray(b.lines)) setLines(b.lines);
      if (b && b.form) setForm({ ...EMPTY_FORM, ...b.form });
      // Shared item link: #i=<itemId>
      const m = /#i=([^&]+)/.exec(window.location.hash || "");
      if (m) {
        const it = d.menu.items.find((x) => x.id === decodeURIComponent(m[1]));
        if (it) setOpen(it);
      }
    });
    return () => { live = false; };
  }, [load, slug, storeKey]);

  // The location is never stored: it only goes into the WhatsApp message.
  useEffect(() => { if (data) writeStore(storeKey, { lines, form: { ...form, loc: null } }); }, [data, lines, form, storeKey]);

  const w = words(lang);
  const rtl = isRtl(lang);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = rtl ? "rtl" : "ltr";
  }, [lang, rtl]);
  useEffect(() => {
    if (data) document.title = `${shopName(data, lang)} · Menu`;
  }, [data, lang]);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(""), 1800);
    return () => clearTimeout(t);
  }, [toast]);

  const look = useMemo(() => lookOf(data), [data]);
  const ordering = data ? orderingOn(data) : false;
  const dec = data?.menu?.decimals ?? 3;
  const itemsById = useMemo(() => new Map((data?.menu?.items || []).map((i) => [i.id, i])), [data]);
  const hidden = useMemo(() => new Set(data?.hiddenCats || []), [data]);

  const sections = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    const byCat = new Map();
    for (const it of data.menu.items) {
      if (hidden.has(it.c)) continue;
      if (needle) {
        const hay = `${itemName(data, lang, it)} ${it.n} ${it.k || ""}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      if (!byCat.has(it.c)) byCat.set(it.c, []);
      byCat.get(it.c).push(it);
    }
    return orderedCats(data.menu.cats, look.catOrder).filter((c) => byCat.has(c.id)).map((c) => ({ cat: c, items: byCat.get(c.id) }));
  }, [data, lang, q, hidden, look.catOrder]);

  const popular = useMemo(() => {
    if (!data || q.trim()) return [];
    return look.popular.map((id) => itemsById.get(id)).filter((it) => it && !it.so && !hidden.has(it.c));
  }, [data, q, look.popular, itemsById, hidden]);

  // Basket lines resolved against today's menu (prices and sold out come from the POS).
  const basket = useMemo(() => lines.map((l) => {
    const it = itemsById.get(l.itemId);
    if (!it || it.so) return null;
    const size = l.sizeId ? (it.s || []).find((s) => s.id === l.sizeId) : null;
    if (l.sizeId && (!size || size.so)) return null;
    return { ...l, item: it, size, priceCents: size ? size.p : it.p };
  }).filter(Boolean), [lines, itemsById]);
  const count = basket.reduce((a, l) => a + l.qty, 0);
  const total = basket.reduce((a, l) => a + l.qty * l.priceCents, 0);
  const qtyOf = (itemId) => basket.filter((l) => l.itemId === itemId).reduce((a, l) => a + l.qty, 0);

  const addLine = useCallback((line) => {
    setLines((prev) => {
      const k = lineKey(line);
      const at = prev.findIndex((l) => lineKey(l) === k);
      if (at >= 0) return prev.map((l, i) => (i === at ? { ...l, qty: Math.min(99, l.qty + line.qty) } : l));
      return [...prev, line];
    });
  }, []);
  const lessOf = (itemId) => {
    const last = [...lines].reverse().find((l) => l.itemId === itemId);
    if (last) setQty(lineKey(last), last.qty - 1);
  };
  const setQty = (key, qty) => setLines((prev) => (qty <= 0 ? prev.filter((l) => lineKey(l) !== key) : prev.map((l) => (lineKey(l) === key ? { ...l, qty: Math.min(99, qty) } : l))));

  const shareItem = async (it) => {
    const url = `${window.location.origin}${window.location.pathname}${window.location.search}#i=${encodeURIComponent(it.id)}`;
    const title = `${itemName(data, lang, it)} · ${shopName(data, lang)}`;
    try {
      if (navigator.share) { await navigator.share({ title, url }); return; }
    } catch { return; /* cancelled */ }
    try { await navigator.clipboard.writeText(url); setToast(w.copied); } catch { /* no clipboard */ }
  };

  if (data === undefined) {
    return <div className="page"><div className="loading" aria-live="polite">…</div></div>;
  }
  if (data === null) {
    return (
      <div className="page">
        <div className="off">
          <h1>{w.offTitle}</h1>
          <p>{w.offText}</p>
        </div>
      </div>
    );
  }

  const langs = ["en", ...(data.langs || [])];
  const chooseLang = (l) => { setLang(l); writeStore(`gtctMenuLang:${slug}`, l); setLangOpen(false); };
  const shop = look.shop;
  const contacts = [
    shop.phone ? { k: "call", href: telLink(shop.phone), label: w.call, icon: "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" } : null,
    shop.whatsapp ? { k: "wa", href: waLink(shop.whatsapp), label: w.whatsapp, icon: "M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 21l2.1-5.6A8.4 8.4 0 1 1 21 11.5z" } : null,
    safeUrl(shop.map) ? { k: "map", href: safeUrl(shop.map), label: w.map, icon: "M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21zM12 7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z" } : null,
    shop.instagram ? { k: "ig", href: instagramLink(shop.instagram), label: w.instagram, icon: "M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM17.5 6.5h.01" } : null,
  ].filter((c) => c && c.href);
  const updated = data.menuAt ? new Date(data.menuAt).toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric" }) : "";
  const sub = shopSubName(data, lang);
  const tagline = shopTagline(data, lang);
  const itemProps = (it) => ({ it, data, lang, dec, w, ordering, qty: qtyOf(it.id), onOpen: () => setOpen(it), onLess: () => lessOf(it.id), photo: data.photos?.[it.id] });

  return (
    <div className={`page layout-${look.layout}${count ? " has-bar" : ""}`} dir={rtl ? "rtl" : "ltr"} style={{ "--brand": look.color }}>
      <header className={`top${look.cover ? " with-cover" : ""}`}>
        {look.cover ? <img className="cover" src={look.cover} alt="" decoding="async" /> : null}
        <div className="top-in">
          <div className="top-row">
            <div className="title">
              {look.logo ? <img className="logo" src={look.logo} alt="" decoding="async" /> : null}
              <div className="names">
                <h1>{shopName(data, lang)}</h1>
                {sub ? <bdi className="sub-name">{sub}</bdi> : null}
                {tagline ? <span className="tagline">{tagline}</span> : null}
              </div>
            </div>
            {langs.length > 1 ? (
              <button type="button" className="lang-btn" onClick={() => setLangOpen(true)} aria-label={w.lang}>
                {nativeLangName(lang)} <span aria-hidden="true">▾</span>
              </button>
            ) : null}
          </div>
          {contacts.length ? (
            <nav className="contacts" aria-label="Contact">
              {contacts.map((c) => (
                <a key={c.k} href={c.href} target={c.k === "call" ? undefined : "_blank"} rel="noreferrer" className="cbtn">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={c.icon} /></svg>
                  {c.label}
                </a>
              ))}
            </nav>
          ) : null}
          {shop.hours ? <p className="sub"><bdi>{shop.hours}</bdi></p> : data.currency ? <p className="sub">{w.prices} {data.currency}</p> : null}
        </div>
      </header>

      <div className="bar">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={w.search} aria-label={w.search} />
        {!q && sections.length > 1 ? (
          <nav className="chips" aria-label="Categories">
            {popular.length ? <a href="#c-popular" className="on">{w.popular}</a> : null}
            {sections.map(({ cat }) => (
              <a key={cat.id} href={`#c-${cat.id}`}>{catName(data, lang, cat)}</a>
            ))}
          </nav>
        ) : null}
      </div>

      <main className="list">
        {popular.length ? (
          <section id="c-popular">
            <h2>{w.popular}</h2>
            {look.layout === "text" ? popular.map((it) => <TextRow key={it.id} {...itemProps(it)} />) : (
              <div className="pop-row">{popular.map((it) => <Card key={it.id} {...itemProps(it)} />)}</div>
            )}
          </section>
        ) : null}
        {!sections.length ? <p className="none">{w.nothing}</p> : null}
        {sections.map(({ cat, items: all }) => {
          // Sub-category filter (e.g. Burgers, Wraps & Rolls) when the POS has them for this category.
          const subs = !q && Array.isArray(cat.s) ? cat.s.filter((x) => all.some((it) => it.sc === x.id)) : [];
          const pick = subs.some((x) => x.id === subSel[cat.id]) ? subSel[cat.id] : "";
          const items = pick ? all.filter((it) => it.sc === pick) : all;
          return (
            <section key={cat.id} id={`c-${cat.id}`}>
              <h2>{catName(data, lang, cat)}</h2>
              {subs.length > 1 ? (
                <div className="subs" role="group" aria-label={catName(data, lang, cat)}>
                  {[{ id: "", n: w.all }, ...subs].map((x) => (
                    <button key={x.id || "all"} type="button" aria-pressed={pick === x.id} className={pick === x.id ? "on" : ""}
                      onClick={() => setSubSel((m) => ({ ...m, [cat.id]: x.id }))}>{x.id ? subName(data, lang, x) : x.n}</button>
                  ))}
                </div>
              ) : null}
              {look.layout === "grid" ? (
                <div className="grid">{items.map((it) => <Card key={it.id} {...itemProps(it)} />)}</div>
              ) : look.layout === "text" ? items.map((it) => <TextRow key={it.id} {...itemProps(it)} />)
                : items.map((it) => <ListRow key={it.id} {...itemProps(it)} />)}
            </section>
          );
        })}

        {shop.hours || shop.address || shop.phone ? (
          <div className="shop-card">
            <b>{shopName(data, lang)}</b>
            {shop.hours ? <span><bdi>{shop.hours}</bdi></span> : null}
            {shop.address ? <span><bdi>{shop.address}</bdi>{safeUrl(shop.map) ? <> · <a href={safeUrl(shop.map)} target="_blank" rel="noreferrer">{w.map}</a></> : null}</span> : null}
            {shop.phone ? <span>{w.call}: <a href={telLink(shop.phone)}><bdi>{shop.phone}</bdi></a></span> : null}
          </div>
        ) : null}
        <p className="foot">{ordering ? "" : `${w.tap}`}{updated ? `${ordering ? "" : " · "}${w.updated} ${updated}` : ""}</p>
      </main>

      {count ? (
        <button type="button" className="basket-bar" onClick={() => setBasketOpen(true)}>
          <span><b>{count} {count === 1 ? w.item : w.items}</b> · <Price cents={total} dec={dec} /> {data.currency || ""}</span>
          <span className="go">{w.viewBasket} {rtl ? "←" : "→"}</span>
        </button>
      ) : null}

      {open ? (
        <ItemSheet item={open} data={data} lang={lang} dec={dec} w={w} ordering={ordering}
          inOrder={basket.filter((l) => l.itemId === open.id)} setLineQty={setQty}
          itemNote={look.order.itemNote !== false} onClose={() => setOpen(null)} onShare={() => void shareItem(open)}
          onAdd={(line) => { addLine(line); setOpen(null); }} />
      ) : null}
      {basketOpen ? (
        <BasketSheet data={data} lang={lang} dec={dec} w={w} basket={basket} total={total} form={form} setForm={setForm}
          setQty={setQty} onClose={() => setBasketOpen(false)} onClear={() => { setLines([]); setBasketOpen(false); }} />
      ) : null}
      {langOpen ? (
        <Sheet label={w.lang} onClose={() => setLangOpen(false)}>
          <div className="sheet-body">
            <h2 className="sheet-title">{w.lang}</h2>
            <div className="langs">
              {langs.map((l) => (
                <button type="button" key={l} className={`lang-opt${l === lang ? " on" : ""}`} onClick={() => chooseLang(l)}
                  lang={l} dir={isRtl(l) ? "rtl" : "ltr"}>
                  <span>{nativeLangName(l)}</span>
                  {l === lang ? <span aria-hidden="true">✓</span> : null}
                </button>
              ))}
            </div>
          </div>
        </Sheet>
      ) : null}
      {toast ? <div className="toast" role="status">{toast}</div> : null}
    </div>
  );
}

function PriceLine({ it, dec, w }) {
  const fp = fromPrice(it);
  return <span className="pr">{fp.from ? <span className="from">{w.from} </span> : null}<Price cents={fp.cents} dec={dec} /></span>;
}

function QtyBadge({ qty, w }) {
  return qty ? <span className="qty-badge" aria-label={`${qty} ${w.inBasket}`}>{qty} ✓</span> : null;
}

function Stepper({ qty, onLess, onMore, w, name }) {
  return (
    <span className="stepper">
      <button type="button" className="qb sm" onClick={onLess} aria-label={qty === 1 ? `${w.remove} ${name}` : `${w.less}: ${name}`}>−</button>
      <b className="qn" aria-label={`${qty} ${w.inBasket}`}>{qty}</b>
      <button type="button" className="qb sm on" onClick={onMore} aria-label={`${w.more}: ${name}`}>+</button>
    </span>
  );
}

function ListRow({ it, data, lang, dec, w, ordering, qty, onOpen, onLess, photo }) {
  const info = itemInfo(data, lang, it);
  return (
    <div className={`item${it.so ? " so" : ""}`}>
      <button type="button" className="item-main" onClick={onOpen}>
        <span className="txt">
          <span className="name">{itemName(data, lang, it)}</span>
          {info ? <span className="info">{info}</span> : null}
          <PriceLine it={it} dec={dec} w={w} />
          {it.so ? <span className="na">{w.soldOut}</span> : null}
        </span>
        {photo ? <img className="thumb" src={photo} alt="" loading="lazy" decoding="async" width="76" height="76" /> : null}
      </button>
      {ordering && !it.so ? (qty ? <Stepper qty={qty} onLess={onLess} onMore={onOpen} w={w} name={itemName(data, lang, it)} /> : (
        <button type="button" className="add" onClick={onOpen} aria-label={`${w.add} ${itemName(data, lang, it)}`}>+</button>
      )) : null}
    </div>
  );
}

function Card({ it, data, lang, dec, w, ordering, qty, onOpen, photo }) {
  const name = itemName(data, lang, it);
  return (
    <button type="button" className={`card${it.so ? " so" : ""}`} onClick={onOpen}>
      {photo ? <img className="card-img" src={photo} alt="" loading="lazy" decoding="async" />
        : <span className="card-img tile" aria-hidden="true">{initials(it.n)}</span>}
      <span className="card-name">{name}</span>
      <span className="card-pr"><PriceLine it={it} dec={dec} w={w} /></span>
      {it.so ? <span className="na card-na">{w.soldOut}</span> : null}
      {ordering && qty ? <span className="card-qty"><QtyBadge qty={qty} w={w} /></span> : null}
    </button>
  );
}

function TextRow({ it, data, lang, dec, w, ordering, qty, onOpen }) {
  const sizes = Array.isArray(it.s) && it.s.length ? it.s : null;
  return (
    <button type="button" className={`trow${it.so ? " so" : ""}`} onClick={onOpen}>
      <span className="tline">
        <span className="name">{itemName(data, lang, it)}</span>
        {ordering && qty ? <QtyBadge qty={qty} w={w} /> : null}
        <span className="dots" aria-hidden="true" />
        <Price cents={fromPrice(it).cents} dec={dec} />
      </span>
      {sizes ? <span className="tsizes">{sizes.map((s) => `${sizeName(data, lang, s)} ${formatPrice(s.p, dec)}`).join(" · ")}</span> : null}
      {it.so ? <span className="na">{w.soldOut}</span> : null}
    </button>
  );
}

function Sheet({ label, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    ref.current?.focus();
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose]);
  return (
    <div className="scrim" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={ref}>
        {children}
      </div>
    </div>
  );
}

const ShareIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13" /></svg>
);

function ItemSheet({ item, data, lang, dec, w, ordering, itemNote, onClose, onShare, onAdd, inOrder = [], setLineQty }) {
  const photo = data.photos?.[item.id];
  const info = itemInfo(data, lang, item);
  const name = itemName(data, lang, item);
  const sizes = Array.isArray(item.s) && item.s.length ? item.s : null;
  const firstOpen = sizes ? (sizes.find((s) => !s.so) || null) : null;
  const [sizeId, setSizeId] = useState(firstOpen?.id || "");
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const canOrder = ordering && !item.so && (!sizes || firstOpen);
  const unit = sizes ? (sizes.find((s) => s.id === sizeId)?.p ?? 0) : item.p;

  return (
    <Sheet label={name} onClose={onClose}>
      <div className={`sheet-photo-wrap${photo ? "" : " no-photo"}`}>
        {photo ? <img className="sheet-photo" src={photo} alt={name} decoding="async" /> : null}
        <div className="sheet-tools">
          <button type="button" className="x" onClick={onShare} aria-label={w.share}><ShareIcon /></button>
          <button type="button" className="x" onClick={onClose} aria-label={w.close}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      </div>
      <div className="sheet-body">
        <h2 className="sheet-title">{name}</h2>
        {info ? <p className="sheet-info">{info}</p> : null}
        {item.so ? <p className="na">{w.soldOut}</p> : null}
        {ordering && inOrder.length ? (
          <div className="in-order">
            <span className="flabel">{w.inOrder}</span>
            {inOrder.map((l) => {
              const key = lineKey(l);
              return (
                <div key={key} className="bline">
                  <div className="bl-txt">
                    <span>{l.size ? sizeName(data, lang, l.size) : itemName(data, lang, item)}</span>
                    {l.note ? <span className="muted" dir="auto">{w.prepNote}: {l.note}</span> : null}
                  </div>
                  <div className="qs">
                    <button type="button" className="qb sm" onClick={() => setLineQty(key, l.qty - 1)} aria-label={l.qty === 1 ? w.remove : w.less}>−</button>
                    <b className="qn">{l.qty}</b>
                    <button type="button" className="qb sm" onClick={() => setLineQty(key, l.qty + 1)} aria-label={w.more}>+</button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
        {canOrder ? (
          <>
            {sizes ? (
              <fieldset className="pick">
                <legend className="sr">{w.size}</legend>
                {sizes.map((s) => (
                  <label key={s.id} className={`pick-opt${sizeId === s.id ? " on" : ""}${s.so ? " so" : ""}`}>
                    <input type="radio" name="size" value={s.id} checked={sizeId === s.id} disabled={!!s.so} onChange={() => setSizeId(s.id)} />
                    <span className="pick-name">{sizeName(data, lang, s)}{s.so ? ` · ${w.soldOut}` : ""}</span>
                    <Price cents={s.p} dec={dec} />
                  </label>
                ))}
              </fieldset>
            ) : null}
            {itemNote ? (
              <>
                <label htmlFor="prep" className="flabel">{w.prepNote} <span className="muted">({w.optional})</span></label>
                <input id="prep" className="finput" value={note} maxLength={120} placeholder={w.prepHint} onChange={(e) => setNote(e.target.value)} dir="auto" />
              </>
            ) : null}
            <div className="add-row">
              <button type="button" className="qb" onClick={() => setQty((x) => Math.max(1, x - 1))} aria-label={w.less}>−</button>
              <b className="qn" aria-live="polite">{qty}</b>
              <button type="button" className="qb" onClick={() => setQty((x) => Math.min(99, x + 1))} aria-label={w.more}>+</button>
              <button type="button" className="add-btn" onClick={() => onAdd({
                itemId: item.id, sizeId: sizes ? sizeId : "", qty, note: note.trim(),
              })}>{w.addTo} · <Price cents={unit * qty} dec={dec} /></button>
            </div>
          </>
        ) : (
          <>
            {sizes ? (
              <div className="sizes">
                {sizes.map((s) => (
                  <div key={s.id} className={`size${s.so ? " so" : ""}`}>
                    <span>{sizeName(data, lang, s)}{s.so ? ` · ${w.soldOut}` : ""}</span>
                    <Price cents={s.p} dec={dec} />
                  </div>
                ))}
              </div>
            ) : (
              <div className="sizes"><div className="size"><span /><Price cents={item.p} dec={dec} /></div></div>
            )}
            <p className="sheet-note">{data.currency ? `${w.prices} ${data.currency}. ` : ""}{ordering ? "" : w.order}</p>
          </>
        )}
      </div>
    </Sheet>
  );
}

function BasketSheet({ data, lang, dec, w, basket, total, form, setForm, setQty, onClose, onClear }) {
  const types = orderTypes(data);
  const type = types.includes(form.type) ? form.type : types[0];
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const [locState, setLocState] = useState("");
  const getLocation = () => {
    if (!navigator.geolocation) { setLocState("fail"); return; }
    setLocState("busy");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setForm((f) => ({ ...f, loc: { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy } }));
        setLocState("");
      },
      (err) => setLocState(err && err.code === 1 ? "denied" : "fail"),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  };
  const send = () => {
    const msg = orderMessage(data, basket.map((l) => ({
      qty: l.qty, name: l.item.n, code: l.item.k, sizeName: l.size?.n || "", note: l.note, priceCents: l.priceCents,
    })), { ...form, type });
    window.open(waLink(lookOf(data).shop.whatsapp, msg), "_blank", "noopener");
  };
  return (
    <Sheet label={w.basket} onClose={onClose}>
      <div className="sheet-body">
        <div className="sheet-head">
          <h2 className="sheet-title">{w.basket}</h2>
          <button type="button" className="x x-plain" onClick={onClose} aria-label={w.close}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        {!basket.length ? <p className="none">{w.empty}</p> : null}
        <div className="blines">
          {basket.map((l) => {
            const key = lineKey(l);
            return (
              <div key={key} className="bline">
                <div className="bl-txt">
                  <b>{itemName(data, lang, l.item)}{l.size ? ` · ${sizeName(data, lang, l.size)}` : ""}</b>
                  {l.note ? <span className="muted" dir="auto">{w.prepNote}: {l.note}</span> : null}
                  <Price cents={l.priceCents * l.qty} dec={dec} />
                </div>
                <div className="qs">
                  <button type="button" className="qb sm" onClick={() => setQty(key, l.qty - 1)} aria-label={l.qty === 1 ? w.remove : w.less}>−</button>
                  <b className="qn">{l.qty}</b>
                  <button type="button" className="qb sm" onClick={() => setQty(key, l.qty + 1)} aria-label={w.more}>+</button>
                </div>
              </div>
            );
          })}
        </div>
        {basket.length ? (
          <>
            <div className="btotal"><span>{w.total}</span><span><Price cents={total} dec={dec} /> {data.currency || ""}</span></div>
            {types.length > 1 ? (
              <div className="seg" role="radiogroup" aria-label="Order type">
                {types.map((t) => (
                  <button key={t} type="button" role="radio" aria-checked={type === t} className={type === t ? "on" : ""}
                    onClick={() => setForm((f) => ({ ...f, type: t }))}>{w[t]}</button>
                ))}
              </div>
            ) : <p className="muted">{w[type]}</p>}
            <label htmlFor="bn" className="flabel">{w.yourName}</label>
            <input id="bn" className="finput" value={form.name} onChange={set("name")} maxLength={60} autoComplete="name" dir="auto" />
            {type === "table" ? (
              <>
                <label htmlFor="bt" className="flabel">{w.tableNo}</label>
                <input id="bt" className="finput" value={form.table} onChange={set("table")} maxLength={10} inputMode="numeric" />
              </>
            ) : null}
            {type === "delivery" ? (
              <>
                <p className="charge" role="note">{w.deliveryCharge}</p>
                <label htmlFor="ba" className="flabel">{w.deliveryAddress}</label>
                <input id="ba" className="finput" value={form.address} onChange={set("address")} maxLength={160} autoComplete="street-address" dir="auto" />
                {form.loc ? (
                  <div className="loc-ok">
                    <span>✓ {w.locAdded}{form.loc.acc ? ` (±${Math.round(form.loc.acc)} m)` : ""}</span>
                    <button type="button" className="linkbtn" onClick={() => setForm((f) => ({ ...f, loc: null }))}>{w.locRemove}</button>
                  </div>
                ) : (
                  <button type="button" className="loc-btn" onClick={getLocation} disabled={locState === "busy"}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>
                    {locState === "busy" ? w.locBusy : w.shareLoc}
                  </button>
                )}
                {locState === "denied" ? <p className="warn" role="alert">{w.locDenied}</p> : null}
                {locState === "fail" ? <p className="warn" role="alert">{w.locFail}</p> : null}
              </>
            ) : null}
            <label htmlFor="bo" className="flabel">{w.orderNote} <span className="muted">({w.optional})</span></label>
            <input id="bo" className="finput" value={form.note} onChange={set("note")} maxLength={160} dir="auto" />
            <button type="button" className="send" onClick={send}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 21l2.1-5.6A8.4 8.4 0 1 1 21 11.5z" /></svg>
              {w.send}
            </button>
            <p className="muted center">{w.sendHint}</p>
            <button type="button" className="linkbtn" onClick={onClear}>{w.clear}</button>
          </>
        ) : null}
      </div>
    </Sheet>
  );
}
