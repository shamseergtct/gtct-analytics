import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useClient } from "../context/ClientContext";
import ModuleHelpButton from "../components/ModuleHelpButton.jsx";
import QrLinkTab from "../components/qrMenu/QrLinkTab.jsx";
import QrLanguagesTab from "../components/qrMenu/QrLanguagesTab.jsx";
import QrDetailsTab from "../components/qrMenu/QrDetailsTab.jsx";
import QrLookTab from "../components/qrMenu/QrLookTab.jsx";
import { MENU_HOST, loadQrMenu, menuUrl, saveQrMenu } from "../utils/qrMenu.js";

/**
 * QR menu (office): the customer menu page at gtctdaily.com/m/<CODE>.
 * The POS sends names, sizes, prices and sold out; the office adds the link, languages,
 * names in other languages, short info and photos here.
 */

const TABS = [
  { id: "link", label: "Link & QR" },
  { id: "langs", label: "Languages" },
  { id: "details", label: "Photos & info" },
  { id: "look", label: "Look" },
];

export default function QrMenu() {
  const { activeClientId: clientId, activeClientData: client } = useClient();
  const { user } = useAuth();
  const [tab, setTab] = useState("link");
  const [state, setState] = useState(null); // { settings, posMenu, posMenuAt }
  const [savedSlug, setSavedSlug] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    if (!clientId) return;
    setErr("");
    try {
      const data = await loadQrMenu(clientId);
      setState(data);
      setSavedSlug(data.settings.slug || "");
      setDirty(false);
    } catch (e) {
      setErr(e?.message || "Could not load the QR menu.");
    }
  }, [clientId]);
  useEffect(() => { setState(null); void load(); }, [load]);

  const patch = useCallback((fn) => {
    setState((s) => (s ? { ...s, settings: fn(s.settings) } : s));
    setDirty(true);
    setNote("");
  }, []);

  const save = useCallback(async (override) => {
    if (!state) return false;
    const settings = override || state.settings;
    setBusy(true);
    setErr("");
    try {
      const clean = await saveQrMenu({
        settings,
        previousSlug: savedSlug,
        posMenu: state.posMenu,
        shopName: client?.name || "",
        currency: String(client?.currency || "").toUpperCase(),
        userUid: user?.uid,
      });
      setState((s) => ({ ...s, settings: { ...s.settings, ...clean } }));
      setSavedSlug(clean.slug);
      setDirty(false);
      setNote("Saved. The menu page shows it now.");
      return true;
    } catch (e) {
      setErr(e?.code === "permission-denied" ? "Not allowed: only the office can change the QR menu." : (e?.message || "Could not save."));
      return false;
    } finally {
      setBusy(false);
    }
  }, [state, savedSlug, client?.name, client?.currency, user?.uid]);

  const menuInfo = useMemo(() => {
    const m = state?.posMenu;
    if (!m) return null;
    const hidden = new Set(state.settings.hiddenCats || []);
    const shown = m.items.filter((i) => !hidden.has(i.c));
    return { items: shown.length, cats: m.cats.length - m.cats.filter((c) => hidden.has(c.id)).length, soldOut: shown.filter((i) => i.so).length };
  }, [state]);

  return (
    <div className="space-y-4 p-3 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold text-slate-100">QR Menu</h1>
            <ModuleHelpButton moduleId="qr-menu" />
          </div>
          <p className="mt-1 text-sm text-slate-400">{client?.name || clientId}</p>
        </div>
        <button type="button" onClick={() => void save()} disabled={!dirty || busy || !state}
          className="min-h-11 rounded-lg bg-white px-5 text-sm font-semibold text-slate-950 disabled:opacity-40">
          {busy ? "Saving…" : dirty ? "Save" : "Saved"}
        </button>
      </div>

      {err ? <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{err}</p> : null}
      {note ? <p className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">{note}</p> : null}

      {!state ? <p className="text-sm text-slate-400">Loading…</p> : (
        <>
          {!state.posMenu ? (
            <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
              The POS has not sent its menu yet. It sends it a few minutes after it is updated to version 0.1.51 or later
              and linked to Analytics. You can set the link now.
            </p>
          ) : null}

          <div role="tablist" aria-label="QR menu" className="flex flex-wrap gap-2 border-b border-slate-800 pb-2">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
                className={`min-h-11 rounded-lg px-4 text-sm font-semibold ${tab === t.id ? "bg-slate-100 text-slate-950" : "text-slate-300 hover:bg-slate-800"}`}>
                {t.label}
              </button>
            ))}
          </div>

          {tab === "link" ? (
            <QrLinkTab settings={state.settings} savedSlug={savedSlug} posMenu={state.posMenu} posMenuAt={state.posMenuAt}
              menuInfo={menuInfo} shopName={client?.name || ""} patch={patch} dirty={dirty} />
          ) : null}
          {tab === "langs" ? (
            <QrLanguagesTab settings={state.settings} posMenu={state.posMenu} patch={patch} onError={setErr} onNote={setNote} />
          ) : null}
          {tab === "look" ? (
            <QrLookTab clientId={clientId} settings={state.settings} posMenu={state.posMenu} patch={patch} save={save}
              onError={setErr} onNote={setNote} busy={busy}
              previewUrl={savedSlug && state.settings.enabled && !dirty ? menuUrl(savedSlug).replace(`https://${MENU_HOST}`, window.location.origin) : ""} />
          ) : null}
          {tab === "details" ? (
            <QrDetailsTab clientId={clientId} settings={state.settings} posMenu={state.posMenu} patch={patch} save={save}
              onError={setErr} onNote={setNote} busy={busy} />
          ) : null}
        </>
      )}
    </div>
  );
}
