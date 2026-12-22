import { useEffect, useId, useMemo, useRef, useState } from "react";

/**
 * Searchable party picker (replaces a long <select>): type part of a name, code or phone.
 * Parties whose name shares a word with `hint` (the POS customer's name) are listed first.
 * extraOption: { value, label } shown at the top (e.g. "+ Create new party").
 */
const norm = (v) => String(v || "").toLowerCase().replace(/\s+/g, " ").trim();
const label = (p) => [p.partyCode, p.name, p.contact || p.phone].filter(Boolean).join(" · ");
const MAX = 40;

export default function PartyPicker({ parties, value, onChange, disabled = false, hint = "", extraOption = null, ariaLabel = "Party" }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const boxRef = useRef(null);
  const inputRef = useRef(null);
  const listId = useId();
  const current = parties.find((p) => p.id === value) || null;

  const hintWords = useMemo(() => norm(hint).split(" ").filter((w) => w.length > 1), [hint]);
  const shown = useMemo(() => {
    const s = norm(q);
    let list = parties;
    if (s) {
      list = parties.filter((p) => norm(`${p.partyCode} ${p.name} ${p.contact || ""} ${p.phone || ""}`).includes(s));
    } else if (hintWords.length) {
      const score = (p) => hintWords.filter((w) => norm(p.name).includes(w)).length;
      list = [...parties].sort((a, b) => score(b) - score(a));
    }
    return list.slice(0, MAX);
  }, [parties, q, hintWords]);
  const options = useMemo(() => [...(extraOption ? [{ id: extraOption.value, text: extraOption.label, extra: true }] : []),
    ...shown.map((p) => ({ id: p.id, text: label(p) }))], [extraOption, shown]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const start = () => {
    if (disabled) return;
    setQ("");
    setActive(0);
    setOpen(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  const pick = (id) => {
    setOpen(false);
    if (id !== value) onChange(id);
  };
  const onKey = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, options.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); if (options[active]) pick(options[active].id); }
    else if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
  };

  return (
    <div ref={boxRef} className="relative w-full">
      {!open ? (
        <button type="button" disabled={disabled} onClick={start} aria-label={ariaLabel}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-left text-sm text-slate-100 hover:border-slate-500 disabled:opacity-60">
          <span className={`truncate ${current ? "" : "text-slate-400"}`}>{current ? label(current) : "Choose party…"}</span>
          <span aria-hidden="true" className="text-slate-500">⌄</span>
        </button>
      ) : (
        <>
          <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKey}
            placeholder="Search name, code or phone" aria-label={ariaLabel} role="combobox" aria-expanded="true" aria-controls={listId}
            className="w-full rounded-lg border border-blue-500 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 outline-none" />
          <ul id={listId} role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-slate-700 bg-slate-950 py-1 shadow-2xl">
            {options.map((o, i) => (
              <li key={o.id} role="option" aria-selected={o.id === value}>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o.id)} onMouseEnter={() => setActive(i)}
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm ${i === active ? "bg-slate-800" : ""} ${o.extra ? "text-sky-300" : "text-slate-100"}`}>
                  <span className="w-3 text-emerald-300">{o.id === value ? "✓" : ""}</span>
                  <span className="truncate">{o.text}</span>
                </button>
              </li>
            ))}
            {!shown.length ? <li className="px-3 py-2 text-sm text-slate-400">No party matches “{q}”.</li> : null}
            {shown.length === MAX ? <li className="px-3 py-1.5 text-xs text-slate-500">Type more to narrow the list.</li> : null}
          </ul>
        </>
      )}
    </div>
  );
}
