import { useMemo, useRef, useState } from "react";
import { LANG_CHOICES, applyNamesCsv, countNamed, namesCsv, sizeNames } from "../../utils/qrMenu.js";
import { baseLang, englishLangName, isRtl, nativeLangName } from "../../menu/menuShared.js";

const box = "rounded-xl border border-slate-800 bg-slate-950/40";
const input = "h-10 w-full rounded-lg border bg-slate-950 px-2.5 text-sm text-slate-100";
const btn2 = "min-h-10 rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40";

function NameInput({ lang, value, onChange, label }) {
  const empty = !String(value || "").trim();
  return (
    <input aria-label={label} value={value || ""} onChange={(e) => onChange(e.target.value)} maxLength={120}
      dir={isRtl(lang) ? "rtl" : "ltr"} lang={lang} placeholder="Shows English until filled"
      className={`${input} ${empty ? "border-amber-700/70" : "border-slate-700"}`} />
  );
}

export default function QrLanguagesTab({ settings, posMenu, patch, onError, onNote }) {
  const langs = settings.langs || [];
  const [adding, setAdding] = useState("");
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const fileRef = useRef(null);

  const addLang = (raw) => {
    const code = baseLang(raw);
    if (!/^[a-z]{2,3}$/.test(code) || code === "en" || langs.includes(code)) return;
    patch((s) => ({ ...s, langs: [...(s.langs || []), code] }));
    setAdding("");
  };
  const removeLang = (code) => {
    if (!window.confirm(`Remove ${englishLangName(code)}? Its names and info are deleted when you save.`)) return;
    patch((s) => ({ ...s, langs: (s.langs || []).filter((l) => l !== code) }));
  };
  const setName = (lang, key, id, text) => patch((s) => ({
    ...s,
    names: { ...s.names, [lang]: { ...(s.names?.[lang] || {}), [key]: { ...(s.names?.[lang]?.[key] || {}), [id]: text } } },
  }));

  const sizes = useMemo(() => sizeNames(posMenu), [posMenu]);
  const missing = (key, id) => langs.some((l) => !String(settings.names?.[l]?.[key]?.[id] || "").trim());
  const needle = q.trim().toLowerCase();
  const items = (posMenu?.items || []).filter((it) => (!cat || it.c === cat)
    && (!needle || `${it.n} ${it.k || ""}`.toLowerCase().includes(needle))
    && (!onlyMissing || missing("items", it.id)));
  const cats = (posMenu?.cats || []).filter((c) => (!needle || c.n.toLowerCase().includes(needle)) && (!onlyMissing || missing("cats", c.id)) && (!cat || c.id === cat));
  const sizeRows = cat ? [] : sizes.filter((s) => (!needle || s.label.toLowerCase().includes(needle)) && (!onlyMissing || missing("sizes", s.key)));

  const download = () => {
    const blob = new Blob([namesCsv(settings, posMenu)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "menu-names.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const upload = async (file) => {
    if (!file) return;
    try {
      const { names, info, changed } = applyNamesCsv(settings, await file.text());
      patch((s) => ({ ...s, names, info }));
      onNote(changed ? `${changed} names or info lines read from the list. Check them, then Save.` : "The list had no changes.");
    } catch (e) {
      onError(e?.message || "Could not read the list.");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const head = (text) => (
    <tr><td colSpan={1 + langs.length} className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-slate-400">{text}</td></tr>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className={`${box} flex flex-col gap-3 p-4`}>
        <div className="text-sm font-semibold text-slate-100">Languages on the menu page</div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex min-h-9 items-center rounded-full bg-slate-800 px-3 text-sm text-slate-300">English · from the POS</span>
          {langs.map((l) => (
            <span key={l} className="inline-flex min-h-9 items-center gap-2 rounded-full bg-emerald-950 pl-3 text-sm text-emerald-300">
              <span lang={l}>{nativeLangName(l)}</span>
              <span>{englishLangName(l)} · {countNamed(settings, l, posMenu)} of {posMenu?.items?.length || 0}</span>
              <button type="button" onClick={() => removeLang(l)} aria-label={`Remove ${englishLangName(l)}`}
                className="h-9 w-9 rounded-full text-emerald-300 hover:bg-emerald-900">×</button>
            </span>
          ))}
          <label htmlFor="add-lang" className="sr-only">Add a language</label>
          <select id="add-lang" value="" onChange={(e) => addLang(e.target.value)}
            className="h-9 rounded-full border border-dashed border-slate-600 bg-slate-950 px-3 text-sm text-slate-200">
            <option value="">+ Add a language…</option>
            {LANG_CHOICES.filter((c) => !langs.includes(c.code)).map((c) => (
              <option key={c.code} value={c.code}>{c.label}</option>
            ))}
          </select>
          <span className="inline-flex items-center gap-1 text-sm text-slate-400">
            or code
            <input aria-label="Language code" value={adding} onChange={(e) => setAdding(e.target.value.slice(0, 3))} placeholder="e.g. ta"
              onKeyDown={(e) => { if (e.key === "Enter") addLang(adding); }}
              className="h-9 w-16 rounded-lg border border-slate-700 bg-slate-950 px-2 text-sm text-slate-100" />
            <button type="button" className={btn2} disabled={!adding} onClick={() => addLang(adding)}>Add</button>
          </span>
        </div>
        <p className="text-xs text-slate-400">The customer's phone language opens first, if it is here. Otherwise English.</p>
      </div>

      {!langs.length ? <p className="text-sm text-slate-400">Add a language to type names for it.</p> : !posMenu ? (
        <p className="text-sm text-slate-400">Names can be typed once the POS has sent its menu.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input aria-label="Search items" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search item or code"
              className="h-10 w-52 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-100" />
            <select aria-label="Category" value={cat} onChange={(e) => setCat(e.target.value)}
              className="h-10 rounded-lg border border-slate-700 bg-slate-950 px-2 text-sm text-slate-100">
              <option value="">All categories</option>
              {posMenu.cats.map((c) => <option key={c.id} value={c.id}>{c.n}</option>)}
            </select>
            <label className="flex items-center gap-2 text-sm text-slate-200">
              <input type="checkbox" className="h-4 w-4" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /> Only missing names
            </label>
            <span className="flex-1" />
            <button type="button" className={btn2} onClick={download}>Download list</button>
            <button type="button" className={btn2} onClick={() => fileRef.current?.click()}>Upload filled list</button>
            <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} />
          </div>

          <div className={`${box} overflow-x-auto`}>
            <table className="w-full min-w-[560px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-left text-xs text-slate-400">
                  <th className="px-3 py-2 font-semibold">English (from the POS)</th>
                  {langs.map((l) => <th key={l} className="px-3 py-2 font-semibold">{englishLangName(l)}</th>)}
                </tr>
              </thead>
              <tbody>
                {cats.length ? head("Categories") : null}
                {cats.map((c) => (
                  <tr key={c.id} className="border-b border-slate-800/70">
                    <td className="px-3 py-1.5 text-slate-100">{c.n}</td>
                    {langs.map((l) => (
                      <td key={l} className="px-3 py-1.5">
                        <NameInput lang={l} label={`Category ${c.n} in ${englishLangName(l)}`} value={settings.names?.[l]?.cats?.[c.id]} onChange={(v) => setName(l, "cats", c.id, v)} />
                      </td>
                    ))}
                  </tr>
                ))}
                {sizeRows.length ? head("Size names (used for every item)") : null}
                {sizeRows.map((s) => (
                  <tr key={s.key} className="border-b border-slate-800/70">
                    <td className="px-3 py-1.5 text-slate-300">{s.label}</td>
                    {langs.map((l) => (
                      <td key={l} className="px-3 py-1.5">
                        <NameInput lang={l} label={`Size ${s.label} in ${englishLangName(l)}`} value={settings.names?.[l]?.sizes?.[s.key]} onChange={(v) => setName(l, "sizes", s.key, v)} />
                      </td>
                    ))}
                  </tr>
                ))}
                {items.length ? head("Items") : null}
                {items.map((it) => (
                  <tr key={it.id} className="border-b border-slate-800/70">
                    <td className="px-3 py-1.5 text-slate-100">{it.n} {it.k ? <span className="text-xs text-slate-500">{it.k}</span> : null}</td>
                    {langs.map((l) => (
                      <td key={l} className="px-3 py-1.5">
                        <NameInput lang={l} label={`${it.n} in ${englishLangName(l)}`} value={settings.names?.[l]?.items?.[it.id]} onChange={(v) => setName(l, "items", it.id, v)} />
                      </td>
                    ))}
                  </tr>
                ))}
                {!cats.length && !sizeRows.length && !items.length ? (
                  <tr><td colSpan={1 + langs.length} className="px-3 py-6 text-center text-slate-400">{onlyMissing ? "Nothing missing here." : "No match."}</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-400">Prices, sold out and new items come from the POS. A new item shows in English until its name is added here.</p>
        </>
      )}
    </div>
  );
}
