import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useClient } from "../context/ClientContext";
import { formatMoneyLocale, toMinorUnits } from "../utils/money.js";
import { sendClientDocument } from "../utils/clientDocs.js";
import PurchaseOrders from "./PurchaseOrders.jsx";
import ShopPosDay from "./ShopPosDay.jsx";
import {
  ACCOUNT_LABEL, accountKeys, cancelEntry, closeDay, editPayout, getDay, listDayEntries, localDate,
  officeChecked, openDay, openDayOf, saveCount, savePayout, saveTransfer, saveZReport, shopBanks, shopParties,
  BILL_CATEGORIES, PAY_LABEL, fixedBills, saveFixedBill, shopDues,
} from "../utils/shopMoney.js";

/**
 * Shop page (Basic package — the shop has its own till, not the GTCT POS).
 * The shop enters its day the same way as on the GTCT POS: opening amounts, money paid out,
 * money moved between accounts, the Z-report and the closing count. Closing the day sends
 * the office the same day file a GTCT POS sends, so moving to the GTCT POS later changes nothing
 * for the office.
 */

const LOCKER_AUTO = "Not counted (worked out)";
const KIND = { PURCHASE: "Purchase", EXPENSE: "Expense", SALARY: "Salary", OTHER: "Other" };
const box = "rounded-xl border border-slate-800 bg-slate-950/40 p-3";
const input = "rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100";
const btn = "rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50";
const btn2 = "rounded-lg border border-slate-600 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50";
const rand = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const thisMonth = () => localDate().slice(0, 7);

function accountOptions(banks, withLocker = true) {
  return [
    { v: "DRAWER", label: ACCOUNT_LABEL.DRAWER },
    ...(withLocker ? [{ v: "LOCKER", label: ACCOUNT_LABEL.LOCKER }] : []),
    { v: "PETTY", label: ACCOUNT_LABEL.PETTY },
    ...banks.map((b) => ({ v: `BANK:${b.id}`, label: b.label })),
  ];
}
function sideOf(v, banks) {
  if (v.startsWith("BANK:")) {
    const id = v.slice(5);
    return { account: "BANK", bankAccountId: id, label: banks.find((b) => b.id === id)?.label || "Bank", bankName: banks.find((b) => b.id === id)?.label || "Bank" };
  }
  return { account: v, bankAccountId: "", label: ACCOUNT_LABEL[v] };
}

/** Photo / PDF to the office's Documents; returns the shop's document id (the part after "<clientId>_"). */
async function uploadPhoto({ clientId, client, file, type, note, user, userName }) {
  const id = rand();
  await sendClientDocument({ clientId, clientName: client?.name || "", type, note, files: [file], user, userName, docId: `${clientId}_${id}` });
  return id;
}

export default function ShopDay() {
  const { user, profile, displayName, isStaff, canManageShopOps } = useAuth();
  const { activeClientId: clientId, activeClientData: client, currencyDecimals: dec } = useClient();
  const [tab, setTab] = useState("today");
  const [date, setDate] = useState(localDate());
  const [day, setDay] = useState(null);
  const [banks, setBanks] = useState([]);
  const [parties, setParties] = useState({ suppliers: [], staff: [], customers: [] });
  const [entries, setEntries] = useState({ payouts: [], transfers: [] });
  const [checkedAt, setCheckedAt] = useState(0);
  const [bills, setBills] = useState([]);
  const [msg, setMsg] = useState({ ok: true, text: "" });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const allowed = canManageShopOps || (isStaff && profile?.shopMoney === true);
  const webShop = client?.moneyEntry === "WEB";
  const m = useCallback((c) => formatMoneyLocale((Number(c) || 0) / 10 ** dec, dec), [dec]);
  const toC = useCallback((v) => toMinorUnits(v, dec), [dec]);
  const fromC = useCallback((c) => ((Number(c) || 0) / 10 ** dec).toFixed(dec), [dec]);

  const load = useCallback(async (d) => {
    if (!clientId || !webShop) return;
    setLoading(true);
    try {
      const [b, p] = await Promise.all([shopBanks(clientId), shopParties(clientId)]);
      setBanks(b);
      setParties(p);
      let useDate = d;
      if (!d) {
        const open = await openDayOf(clientId);
        useDate = open?.businessDate || localDate();
        setDate(useDate);
      }
      const [dd, e, ck, fb] = await Promise.all([getDay(clientId, useDate), listDayEntries(clientId, useDate), officeChecked(clientId, useDate),
        fixedBills(clientId, useDate).catch(() => [])]);
      setDay(dd);
      setEntries(e);
      setCheckedAt(ck);
      setBills(fb);
    } catch (err) {
      setMsg({ ok: false, text: err?.message || "Could not load the day." });
    } finally {
      setLoading(false);
    }
  }, [clientId, webShop]);

  useEffect(() => { load(""); }, [load]);

  async function act(fn, okText) {
    setBusy(true);
    setMsg({ ok: true, text: "" });
    try {
      await fn();
      if (okText) setMsg({ ok: true, text: okText });
      await load(date);
      return true;
    } catch (err) {
      setMsg({ ok: false, text: err?.message || "Something went wrong." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!clientId) return <div className="p-4 text-slate-300">Choose a shop first.</div>;
  if (!allowed) return <div className="p-4 text-slate-300">Ask the shop admin to allow you to use the Shop page.</div>;
  // GTCT POS shop: the day comes from the POS — shown in plain words, nothing to type. Orders work the same.
  if (!webShop) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 p-3 text-slate-100">
        <div className="flex gap-1 border-b border-slate-800">
          {[["today", "Today"], ["money", "Money"], ["orders", "Orders"]].map(([k, l]) => (
            <button key={k} type="button" onClick={() => setTab(k)}
              className={`px-4 py-2 text-sm ${tab === k ? "border-b-2 border-sky-500 font-semibold text-sky-200" : "text-slate-400"}`}>{l}</button>
          ))}
        </div>
        {tab === "orders" ? <PurchaseOrders embedded businessDate={localDate()} /> : <ShopPosDay clientId={clientId} client={client} dec={dec} tab={tab} />}
      </div>
    );
  }

  const open = day?.status === "OPEN";
  const closed = day?.status === "CLOSED";
  const active = (list) => list.filter((x) => x.status === "ACTIVE");
  const common = { clientId, client, date, banks, parties, user, displayName, busy, act, m, toC, fromC, dec, open };
  // Fixed bills overdue or due within 3 days, not paid this month.
  const billsDue = bills.filter((b) => b.isActive !== false && !b.paid && b.daysLeft <= 3);

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-3 text-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Shop · {client?.name}</h1>
        <div className="flex items-center gap-2 text-sm">
          <label className="text-slate-400" htmlFor="shop-date">Business date</label>
          <input id="shop-date" type="date" className={input} value={date}
            onChange={(e) => { setDate(e.target.value); load(e.target.value); }} />
        </div>
      </div>

      {msg.text ? (
        <div className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-emerald-900/40 text-emerald-200" : "bg-rose-900/40 text-rose-200"}`}>{msg.text}</div>
      ) : null}

      <div className="flex gap-1 border-b border-slate-800">
        {[["today", "Today"], ["money", "Money"], ["orders", "Orders"]].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setTab(k)}
            className={`px-4 py-2 text-sm ${tab === k ? "border-b-2 border-sky-500 font-semibold text-sky-200" : "text-slate-400"}`}>{l}</button>
        ))}
      </div>

      {loading ? <div className="text-sm text-slate-400">Loading…</div> : null}

      {!loading && !day ? (
        <div className={box}>
          <p className="text-sm text-slate-300">The day {date} is not opened yet.</p>
          <button type="button" className={`${btn} mt-2`} disabled={busy}
            onClick={() => act(() => openDay(clientId, date, banks, user, displayName), "Day opened. Check the opening amounts.")}>Open the day</button>
        </div>
      ) : null}

      {!loading && day && tab === "today" ? (
        <div className="space-y-4">
          <div className={`${box} flex flex-wrap items-center justify-between gap-2 text-sm`}>
            <span>
              Day {date} ·{" "}
              {open ? <span className="text-emerald-300">Open</span> : <span className="text-slate-300">Closed</span>}
              {closed ? (checkedAt ? <span className="ml-2 text-emerald-300">✓ Office checked</span> : <span className="ml-2 text-amber-300">Waiting for the office</span>) : null}
            </span>
            <span className="text-slate-400">
              Payouts {active(entries.payouts).length} · {m(active(entries.payouts).reduce((n, p) => n + p.totalCents, 0))} · Transfers {active(entries.transfers).length}
            </span>
          </div>
          {billsDue.length ? (
            <div className="rounded-xl border border-amber-700/60 bg-amber-950/30 p-3 text-sm text-amber-100">
              <div className="font-semibold">Bills to pay</div>
              {billsDue.map((b) => (
                <div key={b.id}>
                  {b.name} · {m(b.amountCents)} · {b.daysLeft < 0 ? `overdue since ${b.dueDate}` : b.daysLeft === 0 ? "due today" : `due ${b.dueDate} (in ${b.daysLeft} day${b.daysLeft === 1 ? "" : "s"})`}
                </div>
              ))}
              {open ? <button type="button" className="mt-1 text-xs text-sky-300 underline" onClick={() => setTab("money")}>Pay out in Money</button> : null}
            </div>
          ) : null}
          <CountCard key={`o${day.opening?.at || 0}${banks.length}`} kind="OPEN" day={day} {...common} />
          <ZReportCard day={day} {...common} />
          <CountCard key={`c${day.closing?.at || 0}${banks.length}`} kind="CLOSE" day={day} {...common} />
          {open ? (
            <div className={box}>
              <p className="text-sm text-slate-300">When the Z-report and the closing count are done, close the day. The office gets it at once.</p>
              <button type="button" className={`${btn} mt-2`} disabled={busy || !day.z || !day.closing}
                onClick={() => {
                  if (!window.confirm(`Close the day ${date}? Entries cannot be added after this.`)) return;
                  act(async () => {
                    const out = await closeDay(clientId, date);
                    const diff = Object.entries(out?.expected || {}).map(([k, exp]) => {
                      const line = day.closing.lines.find((l) => l.key === k);
                      return line && line.cents !== exp ? `${line.label}: counted ${m(line.cents)}, expected ${m(exp)}` : null;
                    }).filter(Boolean);
                    if (diff.length) setTimeout(() => setMsg({ ok: false, text: `Day closed. Differences: ${diff.join(" · ")}` }), 0);
                  }, "Day closed and sent to the office.");
                }}>Close the day</button>
            </div>
          ) : null}
        </div>
      ) : null}

      {!loading && day && tab === "money" ? (
        <div className="space-y-4">
          {open ? <PayOutForm {...common} bills={bills} /> : null}
          {open ? <PayoutForm {...common} /> : null}
          {open ? <TransferForm {...common} /> : null}
          <EntryList entries={entries} {...common} />
          {canManageShopOps ? <FixedBillsCard bills={bills} {...common} /> : null}
        </div>
      ) : null}

      {/* Orders to suppliers: make, send on WhatsApp, receive into stock. The office enters the supplier bill. */}
      {!loading && tab === "orders" ? <PurchaseOrders embedded businessDate={date} /> : null}
    </div>
  );
}

function CountCard({ kind, day, banks, open, busy, act, m, toC, fromC, clientId, date, user, displayName, dec }) {
  const saved = kind === "OPEN" ? day.opening : day.closing;
  const keys = accountKeys(banks);
  // The card is re-mounted (key) when the saved count changes, so it starts from the saved lines.
  const [lines, setLines] = useState(() => {
    const by = new Map((saved?.lines || []).map((l) => [l.key, l]));
    return keys.map((k) => {
      const l = by.get(k.key);
      return { key: k.key, label: k.label, value: kind === "CLOSE" && !l ? "" : fromC(l?.cents || 0), lastCloseCents: l?.lastCloseCents ?? null, note: l?.note || "" };
    });
  });
  const [note, setNote] = useState(saved?.note || "");
  const [editing, setEditing] = useState(false);
  // Locker: not counted every time (worked out from transfers); a link opens it when it was counted.
  const savedLocker = (saved?.lines || []).find((l) => l.key === "LOCKER");
  const [lockerOn, setLockerOn] = useState(Boolean(savedLocker && savedLocker.note && savedLocker.note !== LOCKER_AUTO));

  const title = kind === "OPEN" ? "Opening amounts" : "Closing count";
  const done = kind === "OPEN" ? saved?.source === "ADMIN" : !!saved;
  const show = editing || (!done && open);
  const set = (i, patch) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <div className={box}>
      <div className="flex items-center justify-between">
        <span className="font-semibold">{title}</span>
        {done ? <span className="text-xs text-emerald-300">✓ {saved.countedBy}</span> : <span className="text-xs text-amber-300">Not done</span>}
      </div>
      {kind === "OPEN" && !done ? (
        <p className="mt-1 text-xs text-slate-400">
          {saved?.lastCloseDate ? `Filled from the closing count of ${saved.lastCloseDate}. ` : "First day: enter what is in each account. "}
          Check each amount; write a note where it is different.
        </p>
      ) : null}
      {kind === "CLOSE" && !done ? <p className="mt-1 text-xs text-slate-400">Count the money in each account at the end of the day.</p> : null}
      {show ? (
        <div className="mt-2 space-y-2">
          {lines.map((l, i) => {
            if (l.key === "LOCKER" && !lockerOn) {
              return (
                <button key="LOCKER" type="button" className="text-xs text-sky-300 underline" onClick={() => setLockerOn(true)}>
                  {kind === "OPEN" && l.lastCloseCents != null ? `Locker ${m(l.lastCloseCents)} · not counted — counted it? Enter` : "Locker is not counted — counted it today? Enter"}
                </button>
              );
            }
            const changed = kind === "OPEN" && l.lastCloseCents != null && toC(l.value) !== l.lastCloseCents;
            return (
              <div key={l.key} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="w-40 text-slate-300">{l.label}</span>
                <input aria-label={`${title} ${l.label}`} className={`${input} w-32`} inputMode="decimal" value={l.value}
                  placeholder={(0).toFixed(dec)} onChange={(e) => set(i, { value: e.target.value })} />
                {changed ? (
                  <input aria-label={`Note ${l.label}`} className={`${input} flex-1`} placeholder={`Why? Last close ${m(l.lastCloseCents)}`}
                    value={l.note} onChange={(e) => set(i, { note: e.target.value })} />
                ) : null}
              </div>
            );
          })}
          {kind === "CLOSE" ? <input className={`${input} w-full`} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} /> : null}
          <div className="flex gap-2">
            <button type="button" className={btn} disabled={busy || (kind === "CLOSE" && lines.some((l) => l.value === "" && (l.key !== "LOCKER" || lockerOn)))}
              onClick={async () => {
                // Locker not counted: opening keeps the last close's amount; closing leaves it to the close of the day (worked out).
                const out = lines
                  .filter((l) => l.key !== "LOCKER" || lockerOn || kind === "OPEN")
                  .map((l) => (l.key === "LOCKER" && !lockerOn ? { ...l, cents: l.lastCloseCents ?? toC(l.value), note: "" } : { ...l, cents: toC(l.value) }));
                const ok = await act(() => saveCount(clientId, date, kind, out, note, user, displayName),
                  `${title} saved.`);
                if (ok) setEditing(false);
              }}>Save</button>
            {editing ? <button type="button" className={btn2} onClick={() => setEditing(false)}>Cancel</button> : null}
          </div>
        </div>
      ) : (
        <ul className="mt-2 grid gap-x-10 gap-y-1 text-sm sm:grid-cols-2">
          {(saved?.lines || []).map((l) => (
            <li key={l.key} className="flex justify-between gap-2 text-slate-300">
              <span>{l.label}{l.note ? <span className="text-xs text-slate-500"> · {l.note}</span> : null}</span><span>{m(l.cents)}</span>
            </li>
          ))}
        </ul>
      )}
      {open && done && !editing ? <button type="button" className={`${btn2} mt-2`} onClick={() => setEditing(true)}>Change</button> : null}
    </div>
  );
}

/**
 * Z-report for shop staff (laymen): one question per screen.
 * 1 photo · 2 total on the paper · 3 card machines + credit · 4 cash is worked out, staff only confirm it.
 */
function ZReportCard({ day, banks, parties, open, busy, act, m, toC, fromC, clientId, client, date, user, displayName, dec }) {
  const z = day.z;
  const [step, setStep] = useState(0); // 0 = not editing
  const [f, setF] = useState(null);
  const [file, setFile] = useState(null);
  const [err, setErr] = useState("");
  const [cashOwn, setCashOwn] = useState(false);
  const [more, setMore] = useState(false);
  const zero = (0).toFixed(dec);

  const start = useCallback(() => {
    const by = new Map((z?.banks || []).map((b) => [b.accountId, b.cents]));
    const credit = (z?.credit || []).map((c) => ({ ...c, value: fromC(c.cents) }));
    setF({
      total: z ? fromC(z.totalCents) : "", cash: z ? fromC(z.cashCents) : "",
      banks: banks.filter((b) => b.operational).map((b) => ({ accountId: b.accountId || b.id, label: b.label, value: by.get(b.id) ? fromC(by.get(b.id)) : "" })),
      hasCredit: credit.length ? true : z ? false : null,
      credit,
      billCount: z?.billCount ? String(z.billCount) : "", discount: z?.discountCents ? fromC(z.discountCents) : "",
      docId: z?.docId || "",
    });
    setFile(null);
    setErr("");
    setCashOwn(false);
    setMore(!!(z?.billCount || z?.discountCents));
    setStep(1);
  }, [z, banks, fromC]);

  const totalC = f ? toC(f.total) : 0;
  const cardsC = f ? f.banks.reduce((n, b) => n + toC(b.value), 0) : 0;
  const creditC = f && f.hasCredit ? f.credit.reduce((n, c) => n + toC(c.value), 0) : 0;
  const cashShould = totalC - cardsC - creditC;
  const cashC = cashOwn ? toC(f?.cash) : cashShould;
  const adds = cashShould >= 0 && (!cashOwn || cashC === cashShould);

  function next() {
    setErr("");
    if (step === 1 && !file && !f.docId) return setErr("Take the photo of the Z-report first.");
    if (step === 2 && !(totalC > 0)) return setErr("Type the total from the paper.");
    if (step === 3) {
      if (f.hasCredit == null) return setErr("Answer: any sale on credit?");
      if (f.hasCredit && (!f.credit.length || f.credit.some((c) => !(toC(c.value) > 0)))) return setErr("Choose the customer and type the credit amount.");
      if (cashShould < 0) return setErr("Cards and credit are more than the total. Check the amounts.");
    }
    setStep(step + 1);
  }

  async function save() {
    setErr("");
    if (!adds) return setErr("The numbers don't match the total. Check the card amounts.");
    await act(async () => {
      let docId = f.docId;
      if (file) docId = `${clientId}_${await uploadPhoto({ clientId, client, file, type: "OTHER", note: `Z-report ${date}`, user, userName: displayName })}`;
      await saveZReport(clientId, date, {
        totalCents: totalC, cashCents: cashC,
        banks: f.banks.map((b) => ({ accountId: b.accountId, label: b.label, cents: toC(b.value) })),
        credit: f.hasCredit ? f.credit.map((c) => ({ partyId: c.partyId, name: c.name, code: c.code, cents: toC(c.value) })) : [],
        billCount: f.billCount, discountCents: toC(f.discount), docId,
      }, user, displayName);
      setStep(0);
    }, `Z-report saved: ${m(totalC)} (cash ${m(cashC)} · cards ${m(cardsC)}${creditC ? ` · credit ${m(creditC)}` : ""})`);
  }

  const big = `${input} w-full py-3 text-center text-xl`;
  const choice = (on) => `flex-1 rounded-xl border px-4 py-3 text-base ${on ? "border-sky-500 bg-sky-900/40 text-sky-100" : "border-slate-700 text-slate-200"}`;

  return (
    <div className={box}>
      <div className="flex items-center justify-between">
        <span className="font-semibold">Z-report</span>
        {step ? <span className="text-xs text-slate-400">Step {step} of 4</span>
          : z ? <span className="text-xs text-emerald-300">✓ {z.by}</span> : <span className="text-xs text-amber-300">Not entered</span>}
      </div>

      {!step && z ? (
        <p className="mt-2 text-sm text-slate-300">
          Total <span className="font-semibold">{m(z.totalCents)}</span> · cash {m(z.cashCents)} · cards {m(z.banks.reduce((n, b) => n + b.cents, 0))}
          {z.credit.length ? ` · credit ${m(z.credit.reduce((n, c) => n + c.cents, 0))}` : ""}
        </p>
      ) : null}
      {!step && open ? <button type="button" className={`${z ? btn2 : btn} mt-2`} onClick={start}>{z ? "Change" : "Enter the Z-report"}</button> : null}

      {step === 1 ? (
        <div className="mt-3 space-y-3">
          <p className="text-lg text-slate-100">Take a photo of the Z-report</p>
          <label className="flex h-32 cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-slate-600 text-slate-300">
            <span className="text-3xl" aria-hidden="true">📷</span>
            <span className="text-sm">{file ? `Photo ready: ${file.name}` : f.docId ? "Photo saved — tap to take a new one" : "Tap to take the photo"}</span>
            <input aria-label="Z-report photo" type="file" accept="image/*,application/pdf" capture="environment" className="hidden"
              onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </label>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="mt-3 space-y-2">
          <p className="text-lg text-slate-100">Total sales on the paper</p>
          <input aria-label="Total sales" className={big} inputMode="decimal" placeholder={zero} autoFocus value={f.total}
            onChange={(e) => setF({ ...f, total: e.target.value })} />
          <p className="text-xs text-slate-400">The big &quot;Total&quot; line at the bottom of the Z-report.</p>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="mt-3 space-y-3">
          <p className="text-lg text-slate-100">Card machines</p>
          {f.banks.map((b, i) => (
            <label key={b.accountId} className="block">
              <span className="text-sm text-slate-300">{b.label} machine</span>
              <input aria-label={`Card ${b.label}`} className={`${input} mt-1 w-full py-2 text-lg`} inputMode="decimal" placeholder={zero} value={b.value}
                onChange={(e) => setF({ ...f, banks: f.banks.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
            </label>
          ))}
          {!f.banks.length ? <p className="text-sm text-slate-400">No card machine for this shop.</p> : null}
          <p className="pt-2 text-base text-slate-100">Any sale on credit?</p>
          <div className="flex gap-2">
            <button type="button" className={choice(f.hasCredit === false)} onClick={() => setF({ ...f, hasCredit: false })}>No</button>
            <button type="button" className={choice(f.hasCredit === true)}
              onClick={() => setF({ ...f, hasCredit: true, credit: f.credit.length ? f.credit : [{ partyId: "", name: "", code: "", value: "" }] })}>Yes</button>
          </div>
          {f.hasCredit ? (
            <div className="space-y-2">
              {f.credit.map((c, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <select aria-label={`Credit customer ${i + 1}`} className={`${input} flex-1 py-2`} value={c.partyId}
                    onChange={(e) => {
                      const p = parties.customers.find((x) => x.id === e.target.value);
                      setF({ ...f, credit: f.credit.map((x, j) => (j === i ? { ...x, partyId: p?.id || "", name: p?.name || "", code: p?.code || "" } : x)) });
                    }}>
                    <option value="">Customer…</option>
                    {parties.customers.filter((p) => p.id === c.partyId || !f.credit.some((x) => x.partyId === p.id))
                      .map((p) => <option key={p.id} value={p.id}>{[p.code, p.name].filter(Boolean).join(" · ")}</option>)}
                  </select>
                  <input aria-label={`Credit amount ${i + 1}`} className={`${input} w-32 py-2`} inputMode="decimal" placeholder={zero} value={c.value}
                    onChange={(e) => setF({ ...f, credit: f.credit.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
                  {f.credit.length > 1 ? <button type="button" className="text-xs text-rose-300" onClick={() => setF({ ...f, credit: f.credit.filter((_, j) => j !== i) })}>Remove</button> : null}
                </div>
              ))}
              <button type="button" className="text-sm text-sky-300" onClick={() => setF({ ...f, credit: [...f.credit, { partyId: "", name: "", code: "", value: "" }] })}>+ another customer</button>
            </div>
          ) : null}
        </div>
      ) : null}

      {step === 4 ? (
        <div className="mt-3 space-y-3">
          <p className="text-lg text-slate-100">Check the cash</p>
          <div className="rounded-xl bg-slate-900 p-4 text-center">
            <div className="text-sm text-slate-400">Cash on the paper should be</div>
            <div className="text-3xl font-semibold text-slate-100">{m(cashShould)}</div>
          </div>
          {!cashOwn ? (
            <>
              <p className="text-base text-slate-100">Is it the same on the paper?</p>
              <div className="flex gap-2">
                <button type="button" className="flex-1 rounded-xl bg-emerald-600 px-4 py-3 text-base font-semibold text-white disabled:opacity-50" disabled={busy} onClick={save}>Yes, save</button>
                <button type="button" className={choice(false)} onClick={() => { setCashOwn(true); setF({ ...f, cash: "" }); }}>No</button>
              </div>
            </>
          ) : (
            <>
              <label className="block">
                <span className="text-sm text-slate-300">Type the cash from the paper</span>
                <input aria-label="Cash on the paper" className={big} inputMode="decimal" placeholder={zero} autoFocus value={f.cash}
                  onChange={(e) => { setErr(""); setF({ ...f, cash: e.target.value }); }} />
              </label>
              {f.cash !== "" && !adds ? (
                <p className="text-sm text-amber-300">The numbers don&apos;t match the total. Check the card amounts and credit (go Back), or the total.</p>
              ) : null}
              <button type="button" className={`${btn} w-full py-3 text-base`} disabled={busy || f.cash === "" || !adds} onClick={save}>Save</button>
            </>
          )}
          <button type="button" className="text-xs text-slate-400 underline" onClick={() => setMore(!more)}>More (optional)</button>
          {more ? (
            <div className="flex flex-wrap gap-3">
              <Row label="Number of bills" value={f.billCount} onChange={(v) => setF({ ...f, billCount: v.replace(/\D/g, "") })} />
              <Row label="Discount" value={f.discount} onChange={(v) => setF({ ...f, discount: v })} />
            </div>
          ) : null}
        </div>
      ) : null}

      {step ? (
        <div className="mt-3 space-y-2">
          {err ? <p className="text-sm text-amber-300">{err}</p> : null}
          <div className="flex gap-2">
            <button type="button" className={btn2} onClick={() => { setErr(""); setCashOwn(false); if (step === 1) setStep(0); else setStep(step - 1); }}>
              {step === 1 ? "Cancel" : "Back"}
            </button>
            {step < 4 ? <button type="button" className={`${btn} flex-1 py-2 text-base`} onClick={next}>Next</button> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Row({ label, value, onChange }) {
  return (
    <label className="flex items-center gap-2">
      <span className="w-48 text-slate-300">{label}</span>
      <input aria-label={label} className={`${input} w-32`} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function PayoutForm({ banks, parties, busy, act, toC, clientId, client, date, user, displayName, m }) {
  const blank = { kind: "PURCHASE", amount: "", parts: [{ acc: "DRAWER", value: "" }], partyId: "", newName: "", month: thisMonth(), billNo: "", note: "" };
  const [f, setF] = useState(blank);
  const [file, setFile] = useState(null);
  const accs = accountOptions(banks, false);
  const total = toC(f.amount);
  const split = f.parts.length > 1;
  const partsC = split ? f.parts.map((p) => toC(p.value)) : [total];
  const left = total - partsC.reduce((n, c) => n + c, 0);
  const list = f.kind === "SALARY" ? parties.staff : parties.suppliers;
  let need = "";
  if (!(total > 0)) need = "Enter the amount";
  else if (split && left !== 0) need = `${m(Math.abs(left))} ${left > 0 ? "not given to an account" : "too much"}`;
  else if (f.kind === "PURCHASE" && !file) need = "Add the bill photo or PDF";
  else if (f.kind === "PURCHASE" && !f.partyId) need = "Choose the supplier";
  else if (f.kind === "PURCHASE" && f.partyId === "new" && !f.newName.trim()) need = "Type the supplier's name";
  else if (f.kind === "SALARY" && !f.partyId) need = "Choose the staff member";

  async function save() {
    const ok = await act(async () => {
      let posDocId = "";
      if (file) posDocId = await uploadPhoto({ clientId, client, file, type: f.kind === "SALARY" ? "SALARY" : f.kind === "PURCHASE" ? "PURCHASE" : "EXPENSE", note: f.note || KIND[f.kind], user, userName: displayName });
      const p = list.find((x) => x.id === f.partyId);
      const existing = f.kind === "PURCHASE" && f.newName.trim()
        ? parties.suppliers.find((x) => x.name.trim().toLowerCase() === f.newName.trim().toLowerCase()) : null;
      if (existing) throw new Error(`${existing.name} is on the list — choose it.`);
      const payTo = f.partyId === "new" ? { id: "", code: "", name: f.newName.trim(), isNew: true } : p ? { id: p.id, code: p.code, name: p.name } : null;
      await savePayout(clientId, date, {
        kind: f.kind, totalCents: total, note: f.note, posDocId, payTo, payMonth: f.month, billNo: f.billNo,
        parts: f.parts.map((x, i) => ({ ...sideOf(x.acc, banks), cents: partsC[i] })),
      }, user, displayName);
    }, "Payout saved.");
    if (ok) { setF(blank); setFile(null); }
  }

  return (
    <div className={box}>
      <div className="font-semibold">Quick payout</div>
      <div className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
        <select aria-label="Payout kind" className={input} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value, partyId: "", newName: "" })}>
          {Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <input aria-label="Payout amount" className={input} inputMode="decimal" placeholder="Amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        {f.kind === "PURCHASE" || f.kind === "SALARY" ? (
          <select aria-label="Paid to" className={input} value={f.partyId} onChange={(e) => setF({ ...f, partyId: e.target.value })}>
            <option value="">{f.kind === "SALARY" ? "Staff member…" : "Supplier…"}</option>
            {list.map((x) => <option key={x.id} value={x.id}>{[x.code, x.name].filter(Boolean).join(" · ")}</option>)}
            {f.kind === "PURCHASE" ? <option value="new">+ New supplier</option> : null}
          </select>
        ) : null}
        {f.partyId === "new" ? <input aria-label="New supplier name" className={input} placeholder="Supplier's name" value={f.newName} onChange={(e) => setF({ ...f, newName: e.target.value })} /> : null}
        {f.kind === "SALARY" ? <input aria-label="Salary month" type="month" className={input} value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })} /> : null}
        {f.kind === "PURCHASE" ? <input aria-label="Bill number" className={input} placeholder="Bill no. (optional)" value={f.billNo} onChange={(e) => setF({ ...f, billNo: e.target.value })} /> : null}
        <input aria-label="Payout note" className={input} placeholder="Note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </div>
      <div className="mt-2 space-y-1 text-sm">
        <span className="text-slate-400">Paid from</span>
        {f.parts.map((p, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <select aria-label={`Paid from ${i + 1}`} className={input} value={p.acc}
              onChange={(e) => setF({ ...f, parts: f.parts.map((x, j) => (j === i ? { ...x, acc: e.target.value } : x)) })}>
              {accs.map((a) => <option key={a.v} value={a.v}>{a.label}</option>)}
            </select>
            {split ? <input aria-label={`Amount from ${i + 1}`} className={`${input} w-28`} inputMode="decimal" value={p.value}
              onChange={(e) => setF({ ...f, parts: f.parts.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} /> : null}
            {split ? <button type="button" className="text-xs text-rose-300" onClick={() => setF({ ...f, parts: f.parts.filter((_, j) => j !== i) })}>Remove</button> : null}
          </div>
        ))}
        {f.parts.length < 4 ? (
          <button type="button" className="text-xs text-sky-300" onClick={() => setF({ ...f, parts: [...f.parts, { acc: accs.find((a) => !f.parts.some((x) => x.acc === a.v))?.v || "DRAWER", value: "" }] })}>
            + Pay part from another account
          </button>
        ) : null}
      </div>
      <label className="mt-2 block text-sm">
        <span className="text-slate-400">{f.kind === "PURCHASE" ? "Bill photo or PDF (needed)" : "Photo or PDF (optional)"}</span>
        <input aria-label="Payout photo" type="file" accept="image/*,application/pdf" capture="environment" className="mt-1 block text-xs"
          onChange={(e) => setFile(e.target.files?.[0] || null)} />
      </label>
      <div className="mt-2 flex items-center gap-3">
        <button type="button" className={btn} disabled={busy || !!need} onClick={save}>Save payout</button>
        {need ? <span className="text-xs text-amber-300">{need}</span> : null}
      </div>
    </div>
  );
}

/**
 * Pay out (as on the POS): pay a supplier what is due, a staff salary or advance, or a fixed bill.
 * Dues come from the office's books (same as the POS's dues list).
 */
function PayOutForm({ banks, parties, bills, busy, act, toC, clientId, client, date, user, displayName, m, dec }) {
  const blank = { type: "", staffMode: "SALARY", partyId: "", newName: "", billId: "", month: thisMonth(), amount: "", parts: [{ acc: "DRAWER", value: "" }], billNo: "", note: "" };
  const [f, setF] = useState(blank);
  const [file, setFile] = useState(null);
  const [dues, setDues] = useState(null);
  const [duesErr, setDuesErr] = useState("");
  const accs = accountOptions(banks, false);
  const total = toC(f.amount);
  const split = f.parts.length > 1;
  const partsC = split ? f.parts.map((p) => toC(p.value)) : [total];
  const left = total - partsC.reduce((n, c) => n + c, 0);
  const due = (balance) => (Number(balance) > 0 ? ` · due ${m(Math.round(Number(balance) * 10 ** dec))}` : "");
  const suppliers = dues?.suppliers?.length ? dues.suppliers : parties.suppliers;
  const staff = dues?.staff?.length ? dues.staff : parties.staff;
  const billList = (bills || []).filter((b) => b.isActive !== false);

  function choose(type) {
    setF({ ...blank, type });
    setFile(null);
    if (type !== "BILL" && !dues) {
      setDuesErr("");
      shopDues(clientId).then(setDues).catch((e) => setDuesErr(e?.message || "Could not load what is due."));
    }
  }
  function pickBill(id) {
    const b = billList.find((x) => x.id === id);
    const acc = b?.account && accs.some((a) => a.v === b.account) ? b.account : "DRAWER";
    setF({ ...f, billId: id, amount: b ? ((b.amountCents || 0) / 10 ** dec).toFixed(dec) : f.amount, parts: [{ acc, value: "" }] });
  }

  let need = "";
  if (f.type === "SUPPLIER" && !f.partyId) need = "Choose the supplier";
  else if (f.type === "SUPPLIER" && f.partyId === "new" && !f.newName.trim()) need = "Type the supplier's name";
  else if (f.type === "STAFF" && !f.partyId) need = "Choose the staff member";
  else if (f.type === "BILL" && !f.billId) need = "Choose the bill";
  else if (!(total > 0)) need = "Enter the amount";
  else if (split && left !== 0) need = `${m(Math.abs(left))} ${left > 0 ? "not given to an account" : "too much"}`;

  async function save() {
    const ok = await act(async () => {
      const payType = f.type === "STAFF" ? f.staffMode : f.type;
      const bill = billList.find((x) => x.id === f.billId);
      let payTo = null;
      if (f.type === "SUPPLIER") {
        if (f.partyId === "new") {
          const same = suppliers.find((x) => String(x.name).trim().toLowerCase() === f.newName.trim().toLowerCase());
          if (same) throw new Error(`${same.name} is on the list — choose it.`);
          payTo = { id: "", code: "", name: f.newName.trim(), isNew: true };
        } else {
          const x = suppliers.find((y) => y.id === f.partyId);
          payTo = x ? { id: x.id, code: x.code || "", name: x.name } : null;
        }
      } else if (f.type === "STAFF") {
        const x = staff.find((y) => y.id === f.partyId);
        payTo = x ? { id: x.id, code: x.code || "", name: x.name } : null;
      } else if (bill) {
        payTo = { id: "", code: "", name: bill.name };
      }
      let posDocId = "";
      if (file) posDocId = await uploadPhoto({ clientId, client, file, type: payType === "SUPPLIER" ? "PURCHASE" : payType === "BILL" ? "EXPENSE" : "SALARY",
        note: `${PAY_LABEL[payType]}${payTo?.name ? ` · ${payTo.name}` : ""}`, user, userName: displayName });
      await savePayout(clientId, date, {
        payType, totalCents: total, note: f.note, posDocId, payTo, payMonth: f.month, billNo: f.billNo,
        billId: bill?.id || "", billName: bill?.name || "", billCategory: bill?.category || "OTHER",
        parts: f.parts.map((x, i) => ({ ...sideOf(x.acc, banks), cents: partsC[i] })),
      }, user, displayName);
    }, "Paid out.");
    if (ok) { setF(blank); setFile(null); }
  }

  const choice = (on) => `flex-1 rounded-lg border px-3 py-2 text-sm ${on ? "border-sky-500 bg-sky-900/40 text-sky-100" : "border-slate-700 text-slate-200"}`;
  return (
    <div className={box}>
      <div className="font-semibold">Pay out</div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={choice(f.type === "SUPPLIER")} onClick={() => choose("SUPPLIER")}>Supplier</button>
        <button type="button" className={choice(f.type === "STAFF")} onClick={() => choose("STAFF")}>Staff salary / advance</button>
        <button type="button" className={choice(f.type === "BILL")} onClick={() => choose("BILL")}>Fixed bill</button>
      </div>
      {f.type ? (
        <div className="mt-3 space-y-2 text-sm">
          {duesErr && f.type !== "BILL" ? <p className="text-xs text-amber-300">{duesErr} The list below has no due amounts.</p> : null}
          {f.type !== "BILL" && !dues && !duesErr ? <p className="text-xs text-slate-400">Loading what is due…</p> : null}
          {f.type === "SUPPLIER" ? (
            <>
              <select aria-label="Supplier" className={`${input} w-full`} value={f.partyId} onChange={(e) => setF({ ...f, partyId: e.target.value })}>
                <option value="">Supplier…</option>
                {suppliers.map((x) => <option key={x.id} value={x.id}>{[x.code, x.name].filter(Boolean).join(" · ")}{due(x.balance)}</option>)}
                <option value="new">+ Supplier not on the list</option>
              </select>
              {f.partyId === "new" ? <input aria-label="New supplier name" className={`${input} w-full`} placeholder="Supplier's name (the office adds it to Parties)" value={f.newName} onChange={(e) => setF({ ...f, newName: e.target.value })} /> : null}
              <input aria-label="Supplier bill number" className={`${input} w-full`} placeholder="Bill no. (optional)" value={f.billNo} onChange={(e) => setF({ ...f, billNo: e.target.value })} />
            </>
          ) : null}
          {f.type === "STAFF" ? (
            <>
              <div className="flex gap-2">
                <button type="button" className={choice(f.staffMode === "SALARY")} onClick={() => setF({ ...f, staffMode: "SALARY" })}>Salary</button>
                <button type="button" className={choice(f.staffMode === "ADVANCE")} onClick={() => setF({ ...f, staffMode: "ADVANCE" })}>Advance</button>
              </div>
              <select aria-label="Staff member" className={`${input} w-full`} value={f.partyId} onChange={(e) => setF({ ...f, partyId: e.target.value })}>
                <option value="">Staff member…</option>
                {staff.map((x) => <option key={x.id} value={x.id}>{[x.code, x.name].filter(Boolean).join(" · ")}{due(x.balance)}</option>)}
              </select>
              {f.staffMode === "SALARY" ? <input aria-label="Salary month" type="month" className={input} value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })} /> : null}
            </>
          ) : null}
          {f.type === "BILL" ? (
            billList.length ? (
              <>
                <select aria-label="Fixed bill" className={`${input} w-full`} value={f.billId} onChange={(e) => pickBill(e.target.value)}>
                  <option value="">Bill…</option>
                  {billList.map((b) => <option key={b.id} value={b.id}>{b.name} · {m(b.amountCents)} · day {b.dayOfMonth}{b.paid ? " · paid this month" : ""}</option>)}
                </select>
                <input aria-label="Bill month" type="month" className={input} value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })} />
              </>
            ) : <p className="text-xs text-slate-400">No fixed bills yet. The shop admin adds them under Fixed bills below.</p>
          ) : null}
          <input aria-label="Pay out amount" className={`${input} w-full`} inputMode="decimal" placeholder="Amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          <div className="space-y-1">
            <span className="text-slate-400">Paid from</span>
            {f.parts.map((p, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <select aria-label={`Pay out from ${i + 1}`} className={input} value={p.acc}
                  onChange={(e) => setF({ ...f, parts: f.parts.map((x, j) => (j === i ? { ...x, acc: e.target.value } : x)) })}>
                  {accs.map((a) => <option key={a.v} value={a.v}>{a.label}</option>)}
                </select>
                {split ? <input aria-label={`Pay out amount from ${i + 1}`} className={`${input} w-28`} inputMode="decimal" value={p.value}
                  onChange={(e) => setF({ ...f, parts: f.parts.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} /> : null}
                {split ? <button type="button" className="text-xs text-rose-300" onClick={() => setF({ ...f, parts: f.parts.filter((_, j) => j !== i) })}>Remove</button> : null}
              </div>
            ))}
            {f.parts.length < 4 ? (
              <button type="button" className="text-xs text-sky-300" onClick={() => setF({ ...f, parts: [...f.parts, { acc: accs.find((a) => !f.parts.some((x) => x.acc === a.v))?.v || "DRAWER", value: "" }] })}>
                + Pay part from another account
              </button>
            ) : null}
          </div>
          <input aria-label="Pay out note" className={`${input} w-full`} placeholder="Note (optional)" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          <label className="block">
            <span className="text-slate-400">Receipt photo or PDF (optional)</span>
            <input aria-label="Pay out photo" type="file" accept="image/*,application/pdf" capture="environment" className="mt-1 block text-xs"
              onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </label>
          <div className="flex items-center gap-3">
            <button type="button" className={btn} disabled={busy || !!need} onClick={save}>Pay out</button>
            <button type="button" className={btn2} onClick={() => setF(blank)}>Cancel</button>
            {need ? <span className="text-xs text-amber-300">{need}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Shop admin: the shop's fixed bills (rent, electricity…) — staff pay them from Pay out. */
function FixedBillsCard({ bills, banks, busy, act, toC, fromC, clientId, user, m }) {
  const [edit, setEdit] = useState(null);
  const accs = accountOptions(banks, false);
  const blank = { id: "", name: "", amount: "", dayOfMonth: "1", category: "UTILITY BILL", account: "DRAWER", isActive: true };
  const start = (b) => setEdit(b ? { id: b.id, name: b.name, amount: fromC(b.amountCents), dayOfMonth: String(b.dayOfMonth), category: b.category || "OTHER", account: b.account || "DRAWER", isActive: b.isActive !== false } : blank);
  return (
    <div className={box}>
      <div className="flex items-center justify-between">
        <span className="font-semibold">Fixed bills</span>
        {!edit ? <button type="button" className={btn2} onClick={() => start(null)}>+ Add bill</button> : null}
      </div>
      {bills.length ? (
        <ul className="mt-2 divide-y divide-slate-800 text-sm">
          {bills.map((b) => (
            <li key={b.id} className={`flex flex-wrap items-center justify-between gap-2 py-2 ${b.isActive === false ? "opacity-50" : ""}`}>
              <span>{b.name} · {m(b.amountCents)} · day {b.dayOfMonth} · {b.category}{b.isActive === false ? " · stopped" : b.paid ? " · ✓ paid this month" : ""}</span>
              <button type="button" className="text-xs text-sky-300" onClick={() => start(b)}>Change</button>
            </li>
          ))}
        </ul>
      ) : <p className="mt-1 text-sm text-slate-400">Rent, electricity, internet… Add them once; a reminder shows on Today when one is due.</p>}
      {edit ? (
        <div className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <input aria-label="Bill name" className={input} placeholder="Name (e.g. Shop rent)" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          <input aria-label="Bill amount" className={input} inputMode="decimal" placeholder="Usual amount" value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} />
          <label className="flex items-center gap-2"><span className="text-slate-400">Due on day</span>
            <input aria-label="Bill day" className={`${input} w-20`} inputMode="numeric" value={edit.dayOfMonth} onChange={(e) => setEdit({ ...edit, dayOfMonth: e.target.value.replace(/\D/g, "") })} />
          </label>
          <select aria-label="Bill category" className={input} value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>
            {BILL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select aria-label="Bill paid from" className={input} value={edit.account} onChange={(e) => setEdit({ ...edit, account: e.target.value })}>
            {accs.map((a) => <option key={a.v} value={a.v}>Usually paid from {a.label}</option>)}
          </select>
          {edit.id ? (
            <label className="flex items-center gap-2"><input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Still paid every month</label>
          ) : null}
          <div className="flex gap-2 sm:col-span-2">
            <button type="button" className={btn} disabled={busy}
              onClick={async () => { const ok = await act(() => saveFixedBill(clientId, { ...edit, amountCents: toC(edit.amount) }, user), "Bill saved."); if (ok) setEdit(null); }}>Save</button>
            <button type="button" className={btn2} onClick={() => setEdit(null)}>Cancel</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function TransferForm({ banks, busy, act, toC, clientId, date, user, displayName }) {
  const accs = accountOptions(banks, true);
  const blank = { from: "DRAWER", to: banks[0] ? `BANK:${banks[0].id}` : "LOCKER", amount: "", note: "" };
  const [f, setF] = useState(blank);
  const same = f.from === f.to;
  return (
    <div className={box}>
      <div className="font-semibold">Transfer</div>
      <div className="mt-2 grid gap-2 text-sm sm:grid-cols-4">
        <select aria-label="Transfer from" className={input} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })}>
          {accs.map((a) => <option key={a.v} value={a.v}>From · {a.label}</option>)}
        </select>
        <select aria-label="Transfer to" className={input} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })}>
          {accs.map((a) => <option key={a.v} value={a.v}>To · {a.label}</option>)}
        </select>
        <input aria-label="Transfer amount" className={input} inputMode="decimal" placeholder="Amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        <input aria-label="Transfer note" className={input} placeholder="Note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </div>
      <div className="mt-2 flex items-center gap-3">
        <button type="button" className={btn} disabled={busy || same || !(toC(f.amount) > 0)}
          onClick={async () => {
            const ok = await act(() => saveTransfer(clientId, date, { from: sideOf(f.from, banks), to: sideOf(f.to, banks), cents: toC(f.amount), note: f.note }, user, displayName), "Transfer saved.");
            if (ok) setF(blank);
          }}>Save transfer</button>
        {same ? <span className="text-xs text-amber-300">From and To must be different</span> : null}
      </div>
    </div>
  );
}

function EntryList({ entries, open, busy, act, m, toC, fromC, user }) {
  const [show, setShow] = useState(false);
  const [edit, setEdit] = useState(null);
  const count = entries.payouts.length + entries.transfers.length;
  const parts = (p) => p.parts.map((x) => (x.account === "BANK" ? x.bankName || "Bank" : ACCOUNT_LABEL[x.account === "CASH" ? "DRAWER" : x.account] || x.account)).join(" + ");
  return (
    <div className={box}>
      <button type="button" className="flex w-full items-center justify-between font-semibold" onClick={() => setShow(!show)}>
        <span>Today&apos;s entries ({count})</span><span className="text-slate-400">{show ? "▲" : "▼"}</span>
      </button>
      {show ? (
        <ul className="mt-2 divide-y divide-slate-800 text-sm">
          {entries.payouts.map((p) => (
            <li key={p.id} className="py-2">
              <div className={`flex flex-wrap justify-between gap-2 ${p.status === "CANCELLED" ? "line-through opacity-60" : ""}`}>
                <span>Payout #{p.no} · {PAY_LABEL[p.payType] || KIND[p.kind]}{p.payTo?.name ? ` · ${p.payTo.name}${p.payTo.isNew ? " (new)" : ""}` : ""}{p.payMonth ? ` · ${p.payMonth}` : ""} · {parts(p)}</span>
                <span className="font-semibold">{m(p.totalCents)}</span>
              </div>
              {p.note ? <div className="text-xs text-slate-500">{p.note}</div> : null}
              {p.status === "CANCELLED" ? <div className="text-xs text-rose-300">Cancelled: {p.cancelReason}</div> : null}
              {open && p.status === "ACTIVE" ? (
                edit?.id === p.id ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <input aria-label="Edit amount" className={`${input} w-28`} value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} />
                    <input aria-label="Edit note" className={input} value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} />
                    <button type="button" className={btn} disabled={busy || p.parts.length > 1}
                      onClick={async () => {
                        const ok = await act(() => editPayout(p.id, { totalCents: toC(edit.amount), note: edit.note, billNo: p.billNo,
                          parts: [{ ...p.parts[0], cents: toC(edit.amount) }] }, user), "Payout changed.");
                        if (ok) setEdit(null);
                      }}>Save</button>
                    <button type="button" className={btn2} onClick={() => setEdit(null)}>Cancel</button>
                    {p.parts.length > 1 ? <span className="text-xs text-amber-300">Paid from 2+ accounts: cancel it and enter again.</span> : null}
                  </div>
                ) : (
                  <div className="mt-1 flex gap-3 text-xs">
                    <button type="button" className="text-sky-300" onClick={() => setEdit({ id: p.id, amount: fromC(p.totalCents), note: p.note })}>Edit</button>
                    <button type="button" className="text-rose-300" disabled={busy}
                      onClick={() => { const r = window.prompt("Why cancel this payout?"); if (r != null) act(() => cancelEntry("shop_payouts", p.id, r, user), "Payout cancelled."); }}>Cancel</button>
                  </div>
                )
              ) : null}
            </li>
          ))}
          {entries.transfers.map((t) => (
            <li key={t.id} className="py-2">
              <div className={`flex flex-wrap justify-between gap-2 ${t.status === "CANCELLED" ? "line-through opacity-60" : ""}`}>
                <span>Transfer #{t.no} · {t.from.label} → {t.to.label}</span><span className="font-semibold">{m(t.cents)}</span>
              </div>
              {t.status === "CANCELLED" ? <div className="text-xs text-rose-300">Cancelled: {t.cancelReason}</div> : null}
              {open && t.status === "ACTIVE" ? (
                <button type="button" className="mt-1 text-xs text-rose-300" disabled={busy}
                  onClick={() => { const r = window.prompt("Why cancel this transfer?"); if (r != null) act(() => cancelEntry("shop_transfers", t.id, r, user), "Transfer cancelled."); }}>Cancel</button>
              ) : null}
            </li>
          ))}
          {!count ? <li className="py-2 text-slate-500">Nothing yet.</li> : null}
        </ul>
      ) : null}
    </div>
  );
}
