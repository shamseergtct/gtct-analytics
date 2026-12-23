import { useEffect, useMemo, useRef, useState } from "react";
import {
  catName, formatPrice, fromPrice, isRtl, itemInfo, itemName, nativeLangName, pickLang, sizeName, words,
} from "./menuShared.js";

/** Customer menu page (gtctdaily.com/m/<CODE>). Read-only: one document per visit. */

function storedLang(slug) {
  try { return localStorage.getItem(`gtctMenuLang:${slug}`) || ""; } catch { return ""; }
}
function storeLang(slug, lang) {
  try { localStorage.setItem(`gtctMenuLang:${slug}`, lang); } catch { /* private mode */ }
}

function Price({ cents, dec }) {
  return <bdi className="price">{formatPrice(cents, dec)}</bdi>;
}

export default function MenuApp({ slug, load }) {
  const [data, setData] = useState(undefined); // undefined = loading, null = not available
  const [lang, setLang] = useState("en");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(null); // item
  const [langOpen, setLangOpen] = useState(false);

  useEffect(() => {
    let live = true;
    load().then((d) => {
      if (!live) return;
      const ok = d && d.enabled === true && d.menu && Array.isArray(d.menu.items);
      setData(ok ? d : null);
      if (ok) {
        const langs = Array.isArray(d.langs) ? d.langs : [];
        const saved = storedLang(slug);
        setLang(saved && (saved === "en" || langs.includes(saved)) ? saved : pickLang(navigator.languages || [navigator.language], langs));
      }
    });
    return () => { live = false; };
  }, [load, slug]);

  const w = words(lang);
  const rtl = isRtl(lang);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = rtl ? "rtl" : "ltr";
  }, [lang, rtl]);
  useEffect(() => {
    if (data?.shopName) document.title = `${data.shopName} · Menu`;
  }, [data?.shopName]);

  const dec = data?.menu?.decimals ?? 3;
  const sections = useMemo(() => {
    if (!data) return [];
    const hidden = new Set(data.hiddenCats || []);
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
    return data.menu.cats.filter((c) => byCat.has(c.id)).map((c) => ({ cat: c, items: byCat.get(c.id) }));
  }, [data, lang, q]);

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
  const chooseLang = (l) => { setLang(l); storeLang(slug, l); setLangOpen(false); };
  const updated = data.menuAt ? new Date(data.menuAt).toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric" }) : "";

  return (
    <div className="page" dir={rtl ? "rtl" : "ltr"}>
      <header className="top">
        <div className="top-row">
          <h1>{data.shopName || "Menu"}</h1>
          {langs.length > 1 ? (
            <button type="button" className="lang-btn" onClick={() => setLangOpen(true)} aria-label={w.lang}>
              {nativeLangName(lang)} <span aria-hidden="true">▾</span>
            </button>
          ) : null}
        </div>
        {data.currency ? <p className="sub">{w.prices} {data.currency}</p> : null}
      </header>

      <div className="bar">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={w.search} aria-label={w.search} />
        {!q && sections.length > 1 ? (
          <nav className="chips" aria-label="Categories">
            {sections.map(({ cat }) => (
              <a key={cat.id} href={`#c-${cat.id}`}>{catName(data, lang, cat)}</a>
            ))}
          </nav>
        ) : null}
      </div>

      <main className="list">
        {!sections.length ? <p className="none">{w.nothing}</p> : null}
        {sections.map(({ cat, items }) => (
          <section key={cat.id} id={`c-${cat.id}`}>
            <h2>{catName(data, lang, cat)}</h2>
            {items.map((it) => {
              const fp = fromPrice(it);
              const info = itemInfo(data, lang, it);
              const photo = data.photos?.[it.id];
              return (
                <button type="button" key={it.id} className={`item${it.so ? " so" : ""}`} onClick={() => setOpen(it)}>
                  <span className="txt">
                    <span className="name">{itemName(data, lang, it)}</span>
                    {info ? <span className="info">{info}</span> : null}
                    <span className="pr">{fp.from ? <span className="from">{w.from} </span> : null}<Price cents={fp.cents} dec={dec} /></span>
                    {it.so ? <span className="na">{w.soldOut}</span> : null}
                  </span>
                  {photo ? <img className="thumb" src={photo} alt="" loading="lazy" decoding="async" width="76" height="76" /> : null}
                </button>
              );
            })}
          </section>
        ))}
        <p className="foot">{w.tap}{updated ? ` · ${w.updated} ${updated}` : ""}</p>
      </main>

      {open ? <ItemSheet item={open} data={data} lang={lang} dec={dec} w={w} onClose={() => setOpen(null)} /> : null}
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
    </div>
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

function ItemSheet({ item, data, lang, dec, w, onClose }) {
  const photo = data.photos?.[item.id];
  const info = itemInfo(data, lang, item);
  const name = itemName(data, lang, item);
  return (
    <Sheet label={name} onClose={onClose}>
      <div className="sheet-photo-wrap">
        {photo ? <img className="sheet-photo" src={photo} alt={name} decoding="async" /> : null}
        <button type="button" className="x" onClick={onClose} aria-label={w.close}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
      <div className="sheet-body">
        <h2 className="sheet-title">{name}</h2>
        {info ? <p className="sheet-info">{info}</p> : null}
        {item.so ? <p className="na">{w.soldOut}</p> : null}
        {Array.isArray(item.s) && item.s.length ? (
          <div className="sizes">
            {item.s.map((s) => (
              <div key={s.id} className={`size${s.so ? " so" : ""}`}>
                <span>{sizeName(data, lang, s)}{s.so ? ` · ${w.soldOut}` : ""}</span>
                <Price cents={s.p} dec={dec} />
              </div>
            ))}
          </div>
        ) : (
          <div className="sizes"><div className="size"><span /><Price cents={item.p} dec={dec} /></div></div>
        )}
        <p className="sheet-note">{data.currency ? `${w.prices} ${data.currency}. ` : ""}{w.order}</p>
      </div>
    </Sheet>
  );
}
