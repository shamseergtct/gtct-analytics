import { useMemo, useRef, useState } from "react";
import { removeMenuPhoto, uploadMenuPhoto } from "../../utils/qrMenu.js";
import { INFO_MAX, englishLangName, isRtl } from "../../menu/menuShared.js";

const box = "rounded-xl border border-slate-800 bg-slate-950/40";
const btn2 = "min-h-10 rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40";

export default function QrDetailsTab({ clientId, settings, posMenu, patch, save, onError, onNote, busy }) {
  const items = useMemo(() => posMenu?.items || [], [posMenu]);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState("");
  const [working, setWorking] = useState("");
  const pickRef = useRef(null);
  const editorRef = useRef(null);
  const camRef = useRef(null);
  const langs = ["en", ...(settings.langs || [])];

  const photoCount = items.filter((i) => settings.photos?.[i.id]).length;
  const infoCount = items.filter((i) => settings.info?.en?.[i.id] || (settings.langs || []).some((l) => settings.info?.[l]?.[i.id])).length;
  const needle = q.trim().toLowerCase();
  const shown = items.filter((i) => !needle || `${i.n} ${i.k || ""}`.toLowerCase().includes(needle));
  const item = items.find((i) => i.id === sel) || shown[0] || null;

  const setInfo = (lang, text) => patch((s) => ({
    ...s, info: { ...s.info, [lang]: { ...(s.info?.[lang] || {}), [item.id]: text.slice(0, INFO_MAX) } },
  }));

  const setPhoto = async (file) => {
    if (!file || !item) return;
    setWorking("photo");
    onError("");
    const old = settings.photos?.[item.id] || "";
    let url = "";
    try {
      url = await uploadMenuPhoto(clientId, item.id, file);
      const next = { ...settings, photos: { ...(settings.photos || {}), [item.id]: url } };
      patch(() => next);
      if (await save(next)) {
        if (old) void removeMenuPhoto(old);
        onNote(`Photo saved for ${item.n}.`);
      } else {
        void removeMenuPhoto(url);
      }
    } catch (e) {
      onError(e?.message || "Could not upload the photo.");
      if (url) void removeMenuPhoto(url);
    } finally {
      setWorking("");
      if (pickRef.current) pickRef.current.value = "";
      if (camRef.current) camRef.current.value = "";
    }
  };
  const removePhoto = async () => {
    const old = settings.photos?.[item.id];
    if (!old) return;
    setWorking("photo");
    const photos = { ...(settings.photos || {}) };
    delete photos[item.id];
    const next = { ...settings, photos };
    patch(() => next);
    if (await save(next)) { void removeMenuPhoto(old); onNote(`Photo removed from ${item.n}.`); }
    setWorking("");
  };

  if (!posMenu) return <p className="text-sm text-slate-400">Photos and info can be added once the POS has sent its menu.</p>;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-slate-400">Photos {photoCount} of {items.length} · Info {infoCount} of {items.length}. Both are optional: an item without them still shows.</p>
      <div className="flex flex-col gap-4 lg:flex-row">
        <div className={`${box} flex max-h-[45vh] flex-none flex-col gap-1 p-2 lg:max-h-[70vh] lg:w-72`}>
          <input aria-label="Search items" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search item or code"
            className="mb-1 h-10 flex-none rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-100" />
          <div className="flex flex-col gap-0.5 overflow-y-auto">
            {shown.map((i) => {
              const hasP = Boolean(settings.photos?.[i.id]);
              const hasI = Boolean(settings.info?.en?.[i.id] || (settings.langs || []).some((l) => settings.info?.[l]?.[i.id]));
              const tag = hasP && hasI ? "Photo · Info" : hasP ? "Photo" : hasI ? "Info" : "—";
              return (
                <button key={i.id} type="button" aria-current={item?.id === i.id}
                  onClick={() => {
                    setSel(i.id);
                    // Phone / narrow screen: the editor is below the list, so jump to it.
                    if (window.matchMedia("(max-width: 1023px)").matches) {
                      setTimeout(() => editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
                    }
                  }}
                  className={`flex min-h-11 items-center justify-between gap-2 rounded-lg px-3 text-left text-sm ${item?.id === i.id ? "bg-slate-800 font-semibold text-slate-50" : "text-slate-200 hover:bg-slate-900"}`}>
                  <span className="truncate">{i.n}</span>
                  <span className={`flex-none rounded-full px-2 py-0.5 text-[11px] ${hasP || hasI ? "bg-emerald-950 text-emerald-300" : "bg-slate-800 text-slate-400"}`}>{tag}</span>
                </button>
              );
            })}
            {!shown.length ? <p className="px-3 py-4 text-sm text-slate-400">No match.</p> : null}
          </div>
        </div>

        {item ? (
          <div ref={editorRef} className={`${box} flex min-w-0 flex-1 scroll-mt-20 flex-col gap-4 p-4`}>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
              {settings.photos?.[item.id] ? (
                <img src={settings.photos[item.id]} alt={item.n} className="aspect-[4/3] w-44 flex-none rounded-lg object-cover" />
              ) : (
                <div className="flex aspect-[4/3] w-44 flex-none items-center justify-center rounded-lg bg-slate-800 text-sm text-slate-400">No photo</div>
              )}
              <div className="flex flex-col gap-2">
                <div className="text-lg font-semibold text-slate-50">{item.n} {item.k ? <span className="text-xs font-normal text-slate-500">{item.k}</span> : null}</div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={btn2} disabled={!!working || busy} onClick={() => pickRef.current?.click()}>
                    {working === "photo" ? "Saving photo…" : settings.photos?.[item.id] ? "Change photo" : "Add photo"}
                  </button>
                  <button type="button" className={btn2} disabled={!!working || busy} onClick={() => camRef.current?.click()}>Take photo</button>
                  {settings.photos?.[item.id] ? (
                    <button type="button" className="min-h-10 rounded-lg px-3 text-sm text-red-300 hover:bg-red-950/40 disabled:opacity-40" disabled={!!working || busy} onClick={() => void removePhoto()}>Remove</button>
                  ) : null}
                </div>
                <span className="text-xs text-slate-400">Made small automatically so the menu stays fast. Saved straight away.</span>
                <input ref={pickRef} type="file" accept="image/*" className="hidden" onChange={(e) => void setPhoto(e.target.files?.[0])} />
                <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void setPhoto(e.target.files?.[0])} />
              </div>
            </div>
            {langs.map((l) => {
              const v = settings.info?.[l]?.[item.id] || "";
              const id = `info-${l}`;
              return (
                <div key={l} className="flex flex-col gap-1">
                  <label htmlFor={id} className="flex justify-between gap-3 text-sm text-slate-400">
                    <span>Short info · {englishLangName(l)}{l !== "en" ? <span className="text-slate-500"> (empty = English)</span> : null}</span>
                    <span className="flex-none tabular-nums">{v.length} / {INFO_MAX}</span>
                  </label>
                  <textarea id={id} value={v} onChange={(e) => setInfo(l, e.target.value)} maxLength={INFO_MAX} rows={2}
                    dir={isRtl(l) ? "rtl" : "ltr"} lang={l}
                    className="min-h-16 w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-sm text-slate-100" />
                </div>
              );
            })}
            <p className="text-xs text-slate-400">Info is saved with the Save button at the top.</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
