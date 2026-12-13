import { useEffect, useMemo, useState } from "react";
import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from "firebase/firestore";
import { Landmark, Pencil, Plus, X } from "lucide-react";
import { db } from "../firebase";
import { useClient } from "../context/ClientContext.jsx";
import { usePosLinkTags } from "../components/restaurant/usePosLinkTags.js";
import ModuleHelpButton from "../components/ModuleHelpButton.jsx";
import {
  formatMoney,
  moneyInputStep,
  parseMoneyInput,
} from "../utils/money.js";
import {
  BANK_ACCOUNT_TYPE_OPERATIONAL,
  BANK_ACCOUNT_TYPES,
  bankAccountTypeLabel,
  normalizeBankAccountType,
} from "../utils/bankAccountTypes.js";

const LABEL_CLASS = "block text-sm font-medium text-gray-300";
const FIELD_CLASS =
  "mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white transition-all focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/60";

const EMPTY_FORM = {
  accountName: "",
  bankName: "",
  accountNumber: "",
  openingBalance: "",
  accountType: BANK_ACCOUNT_TYPE_OPERATIONAL,
  isActive: true,
};

export default function BankAccounts() {
  const { activeClientId, activeClientData, currency, currencyDecimals } =
    useClient();
  const posTags = usePosLinkTags(activeClientId, activeClientData?.shop_type === "restaurant");
  const currencyPrefix = currency ? `${currency} ` : "";

  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState("");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");

  const [isOpen, setIsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [modalError, setModalError] = useState("");
  const [form, setForm] = useState(EMPTY_FORM);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!activeClientId) {
      setAccounts([]);
      setLoading(false);
      setPageError("");
      return undefined;
    }

    setLoading(true);
    const accountsQuery = query(
      collection(db, "bank_accounts"),
      where("clientId", "==", activeClientId)
    );

    return onSnapshot(
      accountsQuery,
      (snapshot) => {
        const rows = snapshot.docs
          .map((item) => ({ id: item.id, ...item.data() }))
          .sort((a, b) =>
            String(a.accountName || "").localeCompare(String(b.accountName || ""))
          );
        setAccounts(rows);
        setLoading(false);
        setPageError("");
      },
      (reason) => {
        setAccounts([]);
        setLoading(false);
        setPageError(reason?.message || "Failed to load bank accounts.");
      }
    );
  }, [activeClientId]);

  useEffect(() => {
    if (!message) return undefined;
    const timeoutId = window.setTimeout(() => setMessage(""), 3000);
    return () => window.clearTimeout(timeoutId);
  }, [message]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter((account) => {
      const type = normalizeBankAccountType(account.accountType);
      if (typeFilter !== "all" && type !== typeFilter) return false;
      if (!q) return true;
      return `${account.accountName || ""} ${account.bankName || ""} ${account.accountNumber || ""} ${bankAccountTypeLabel(type)}`
        .toLowerCase()
        .includes(q);
    });
  }, [accounts, search, typeFilter]);

  function openAdd() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setModalError("");
    setIsOpen(true);
  }

  function openEdit(account) {
    setEditingId(account.id);
    const opening = Number(account.openingBalance);
    setForm({
      accountName: account.accountName || "",
      bankName: account.bankName || "",
      accountNumber: account.accountNumber || "",
      openingBalance: Number.isFinite(opening)
        ? formatMoney(opening, currencyDecimals)
        : "",
      accountType: normalizeBankAccountType(account.accountType),
      isActive: account.isActive !== false,
    });
    setModalError("");
    setIsOpen(true);
  }

  function closeModal() {
    setIsOpen(false);
    setSaving(false);
    setModalError("");
  }

  async function handleSave(event) {
    event.preventDefault();
    setModalError("");

    if (!activeClientId) {
      setModalError("Select an active shop first.");
      return;
    }

    const accountName = String(form.accountName || "").trim();
    const bankName = String(form.bankName || "").trim();
    const accountNumber = String(form.accountNumber || "").trim();
    const accountType = normalizeBankAccountType(form.accountType);
    const openingRaw = String(form.openingBalance || "").trim();
    const openingBalance = openingRaw
      ? parseMoneyInput(openingRaw, currencyDecimals)
      : 0;

    if (!accountName) {
      setModalError("Account name is required.");
      return;
    }
    if (!bankName) {
      setModalError("Bank name is required.");
      return;
    }
    if (openingRaw && (!Number.isFinite(openingBalance) || openingBalance < 0)) {
      setModalError("Opening balance must be a non-negative number.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        clientId: activeClientId,
        accountName,
        bankName,
        accountNumber,
        openingBalance,
        accountType,
        isActive: Boolean(form.isActive),
      };

      if (editingId) {
        await updateDoc(doc(db, "bank_accounts", editingId), {
          ...payload,
          updatedAt: serverTimestamp(),
          updatedAtMs: Date.now(),
        });
        setMessage("Bank account updated.");
      } else {
        await addDoc(collection(db, "bank_accounts"), {
          ...payload,
          createdAt: serverTimestamp(),
          createdAtMs: Date.now(),
        });
        setMessage("Bank account created.");
      }
      closeModal();
    } catch (reason) {
      setModalError(reason?.message || "Failed to save bank account.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(account) {
    setPageError("");
    try {
      await updateDoc(doc(db, "bank_accounts", account.id), {
        isActive: account.isActive === false,
        updatedAt: serverTimestamp(),
        updatedAtMs: Date.now(),
      });
      setMessage(
        account.isActive === false
          ? "Bank account enabled."
          : "Bank account disabled."
      );
    } catch (reason) {
      setPageError(reason?.message || "Failed to update bank account.");
    }
  }

  if (!activeClientId) {
    return (
      <div className="rounded-2xl border border-amber-900/50 bg-amber-950/20 p-6 text-amber-100">
        Select an active shop to manage bank accounts.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-white">
            <Landmark className="h-6 w-6 text-blue-400" />
            Bank Accounts
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Masters for {activeClientData?.name || activeClientId}. Operational
            accounts appear in payment modes; Reserve accounts are for Internal
            Transfer only.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ModuleHelpButton moduleId="bank-accounts" />
          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500"
          >
          <Plus size={16} />
          Add Bank Account
        </button>
        </div>
      </div>

      {pageError ? (
        <div className="rounded-xl border border-red-900 bg-red-950/30 p-3 text-sm text-red-200">
          {pageError}
        </div>
      ) : null}
      {message ? (
        <div className="rounded-xl border border-emerald-900 bg-emerald-950/30 p-3 text-sm text-emerald-200">
          {message}
        </div>
      ) : null}

      <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search account, bank, or number…"
            className={`${FIELD_CLASS} mt-0 sm:flex-1`}
          />
          <select
            value={typeFilter}
            onChange={(event) => setTypeFilter(event.target.value)}
            className={`${FIELD_CLASS} mt-0 sm:w-48`}
            aria-label="Filter by account type"
          >
            <option value="all">All types</option>
            {BANK_ACCOUNT_TYPES.map((row) => (
              <option key={row.value} value={row.value}>
                {row.shortLabel}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/40">
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm text-slate-300">
            <thead className="bg-slate-950/80 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Account Name</th>
                <th className="px-4 py-3">Bank</th>
                <th className="px-4 py-3">Account No.</th>
                <th className="px-4 py-3 text-right">Opening Balance</th>
                <th className="px-4 py-3">Account Type</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    Loading…
                  </td>
                </tr>
              ) : filtered.length ? (
                filtered.map((account) => {
                  const type = normalizeBankAccountType(account.accountType);
                  return (
                  <tr
                    key={account.id}
                    className="border-t border-slate-800/80 hover:bg-slate-950/40"
                  >
                    <td className="px-4 py-3 font-medium text-white">
                      {account.accountName}
                      {posTags.has(account.id) ? (
                        <span
                          className="ml-2 rounded-md bg-emerald-900/40 px-1.5 py-0.5 text-[11px] font-normal text-emerald-200"
                          title={`Linked to POS: ${posTags.get(account.id).join(", ")}`}
                        >
                          POS {posTags.get(account.id).join(", ")}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">{account.bankName || "—"}</td>
                    <td className="px-4 py-3">
                      {account.accountNumber || "—"}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-white">
                      {currencyPrefix}
                      {formatMoney(
                        Number(account.openingBalance) || 0,
                        currencyDecimals
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${
                          type === "RESERVE"
                            ? "bg-violet-950/50 text-violet-300"
                            : "bg-sky-950/50 text-sky-300"
                        }`}
                      >
                        {bankAccountTypeLabel(type)}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${
                          account.isActive === false
                            ? "bg-slate-800 text-slate-400"
                            : "bg-emerald-950/60 text-emerald-300"
                        }`}
                      >
                        {account.isActive === false ? "Disabled" : "Active"}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => openEdit(account)}
                          className="rounded-lg border border-slate-700 p-2 text-slate-300 hover:border-blue-500 hover:text-blue-300"
                          aria-label="Edit bank account"
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleActive(account)}
                          className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                        >
                          {account.isActive === false ? "Enable" : "Disable"}
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    No bank accounts yet. Add Salary, Main, or Maintenance accounts
                    to use them in payment modes.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {isOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-white">
                {editingId ? "Edit Bank Account" : "Add Bank Account"}
              </h2>
              <button
                type="button"
                onClick={closeModal}
                className="rounded-lg border border-slate-700 p-2 text-slate-400 hover:text-white"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            {modalError ? (
              <div className="mb-3 rounded-xl border border-red-900 bg-red-950/30 p-3 text-sm text-red-200">
                {modalError}
              </div>
            ) : null}

            <form onSubmit={handleSave} className="space-y-4">
              <label className={LABEL_CLASS}>
                Account Name
                <input
                  required
                  value={form.accountName}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      accountName: event.target.value,
                    }))
                  }
                  className={FIELD_CLASS}
                  placeholder="e.g. Salary Account"
                />
              </label>
              <label className={LABEL_CLASS}>
                Bank Name
                <input
                  required
                  value={form.bankName}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      bankName: event.target.value,
                    }))
                  }
                  className={FIELD_CLASS}
                  placeholder="e.g. HDFC Bank"
                />
              </label>
              <label className={LABEL_CLASS}>
                Account Number (optional)
                <input
                  value={form.accountNumber}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      accountNumber: event.target.value,
                    }))
                  }
                  className={FIELD_CLASS}
                  placeholder="XXXX1234"
                />
              </label>

              <label className={LABEL_CLASS}>
                Opening Balance{currency ? ` (${currency})` : ""}
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step={moneyInputStep(currencyDecimals)}
                  value={form.openingBalance}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      openingBalance: event.target.value,
                    }))
                  }
                  className={FIELD_CLASS}
                  placeholder={formatMoney(0, currencyDecimals)}
                />
                <span className="mt-1 block text-xs font-normal text-slate-500">
                  Starting balance before recorded transactions. Used when no
                  prior day-close split exists for this account.
                </span>
              </label>

              <fieldset className="space-y-2">
                <legend className={LABEL_CLASS}>Account Type</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {BANK_ACCOUNT_TYPES.map((row) => {
                    const selected = form.accountType === row.value;
                    return (
                      <button
                        key={row.value}
                        type="button"
                        onClick={() =>
                          setForm((current) => ({
                            ...current,
                            accountType: row.value,
                          }))
                        }
                        className={`rounded-xl border px-3 py-3 text-left transition-colors ${
                          selected
                            ? "border-blue-500 bg-blue-950/30"
                            : "border-slate-700 bg-slate-950/60 hover:border-slate-600"
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <span
                            className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                              selected
                                ? "border-blue-400"
                                : "border-slate-600"
                            }`}
                            aria-hidden="true"
                          >
                            {selected ? (
                              <span className="h-2 w-2 rounded-full bg-blue-400" />
                            ) : null}
                          </span>
                          <span>
                            <span className="block text-sm font-semibold text-white">
                              {row.label}
                            </span>
                            <span className="mt-0.5 block text-xs text-slate-400">
                              {row.description}
                            </span>
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      isActive: event.target.checked,
                    }))
                  }
                  className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-blue-600"
                />
                Active
                {form.accountType === "RESERVE"
                  ? " (available in Internal Transfer)"
                  : " (show in payment mode dropdowns)"}
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {saving ? "Saving…" : editingId ? "Update" : "Create"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
