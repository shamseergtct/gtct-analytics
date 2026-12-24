// src/pages/SuperAdmin.jsx
import { useEffect, useMemo, useRef, useState } from "react";
import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import {
  createUserWithEmailAndPassword,
  getAuth,
  signOut,
} from "firebase/auth";
import { getApps, initializeApp } from "firebase/app";

import { db, firebaseConfig } from "../firebase";
import { useAuth } from "../context/AuthContext";
import {
  DEFAULT_SHOP_TYPE,
  SHOP_TYPE_OPTIONS,
  normalizeShopType,
  shopTypeLabel,
} from "../utils/shopTypes.js";
import {
  MAX_CURRENCY_DECIMALS,
  MIN_CURRENCY_DECIMALS,
  clampCurrencyDecimals,
  defaultDecimalsForCurrency,
  moneyPreviewSample,
  normalizeCurrencyCode,
  resolveCurrencyDecimals,
} from "../utils/money.js";
import {
  resetShopMaster,
  resetShopTransactions,
  shopResetConfirmPhrase,
} from "../utils/shopDataReset.js";
import DateInput from "../components/DateInput.jsx";
import PosLicences from "../components/superAdmin/PosLicences.jsx";

// ✅ Secondary auth (does not affect current session)
function getSecondaryAuth() {
  const name = "secondary-auth";
  const existing = getApps().find((a) => a.name === name);
  const secondaryApp = existing || initializeApp(firebaseConfig, name);
  return getAuth(secondaryApp);
}

function norm(s) {
  return String(s || "").trim().toLowerCase();
}

function nowYear() {
  return new Date().getFullYear();
}

// ✅ Client-level defaults: warehouses + invoice numbering + tax/discount
function defaultClientSettings(currency = "INR") {
  const code = normalizeCurrencyCode(currency || "INR") || "INR";
  return {
    currency: code,
    currencyDecimals: defaultDecimalsForCurrency(code),
    shop_type: DEFAULT_SHOP_TYPE,

    warehouses: [{ id: "main", name: "Main Warehouse" }],

    invoice: {
      prefix: "INV-",
      suffix: "",
      padding: 4,
      resetYearly: true, // per client, per year sequence
      year: nowYear(),
      nextNumber: 1,
    },

    tax: {
      enabled: false,
      type: "percent", // percent | fixed
      rate: 0,
      amount: 0,
    },

    discount: {
      enabled: false,
      type: "percent", // percent | fixed
      rate: 0,
      amount: 0,
    },
  };
}

export default function SuperAdmin() {
  const { user, isSuperAdmin } = useAuth();

  const [tab, setTab] = useState("shops"); // 'shops' | 'users'
  const [shops, setShops] = useState([]);
  const [loadingShops, setLoadingShops] = useState(true);

  // ✅ Users list
  const [allUsers, setAllUsers] = useState([]);
  const [loadingUsers, setLoadingUsers] = useState(false);

  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  // Shop creation form
  const [shopId, setShopId] = useState("");
  const [shopName, setShopName] = useState("");
  const [shopCurrency, setShopCurrency] = useState("INR");
  const [shopCurrencyDecimals, setShopCurrencyDecimals] = useState(
    defaultDecimalsForCurrency("INR")
  );
  const [shopType, setShopType] = useState(DEFAULT_SHOP_TYPE);
  const [creatingShop, setCreatingShop] = useState(false);

  // ✅ Shop edit modal
  const [shopEditOpen, setShopEditOpen] = useState(false);
  const [savingShopEdit, setSavingShopEdit] = useState(false);
  const [editingShop, setEditingShop] = useState(null); // {id,...}
  const [resetBusy, setResetBusy] = useState(false);
  const [resetProgress, setResetProgress] = useState("");
  const [txnResetMode, setTxnResetMode] = useState("all"); // all | range
  const [txnResetFrom, setTxnResetFrom] = useState("");
  const [txnResetTo, setTxnResetTo] = useState("");
  const [resetConfirmText, setResetConfirmText] = useState("");
  const [shopEditForm, setShopEditForm] = useState({
    name: "",
    currency: "INR",
    currencyDecimals: defaultDecimalsForCurrency("INR"),
    shop_type: DEFAULT_SHOP_TYPE,
    isActive: true,
  });

  // User creation form
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState("admin"); // admin | shop_admin | partner | staff
  const [selectedShopIds, setSelectedShopIds] = useState([]);
  const [creatingUser, setCreatingUser] = useState(false);

  // ✅ Search
  const [shopSearch, setShopSearch] = useState("");
  const [assignShopSearch, setAssignShopSearch] = useState("");
  const [userSearch, setUserSearch] = useState("");

  // ✅ Edit user modal
  const [editOpen, setEditOpen] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editingUser, setEditingUser] = useState(null); // {id,...}
  const [editShopSearch, setEditShopSearch] = useState("");
  const editModalRef = useRef(null);

  const [editForm, setEditForm] = useState({
    name: "",
    role: "admin",
    isActive: true,
    assignedShops: [],
  });

  const shopsById = useMemo(() => {
    const map = {};
    for (const s of shops) map[s.id] = s;
    return map;
  }, [shops]);

  const filteredShopsForAll = useMemo(() => {
    const q = norm(shopSearch);
    if (!q) return shops;
    return shops.filter((s) => {
      const name = norm(s.name);
      const id = norm(s.id);
      return name.includes(q) || id.includes(q);
    });
  }, [shops, shopSearch]);

  const filteredShopsForAssign = useMemo(() => {
    const q = norm(assignShopSearch);
    if (!q) return shops;
    return shops.filter((s) => {
      const name = norm(s.name);
      const id = norm(s.id);
      return name.includes(q) || id.includes(q);
    });
  }, [shops, assignShopSearch]);

  const filteredUsers = useMemo(() => {
    const q = norm(userSearch);
    if (!q) return allUsers;
    return allUsers.filter((u) => {
      const email = norm(u.email);
      const name = norm(u.name);
      const role = norm(u.role);
      return email.includes(q) || name.includes(q) || role.includes(q);
    });
  }, [allUsers, userSearch]);

  const filteredShopsForEdit = useMemo(() => {
    const q = norm(editShopSearch);
    if (!q) return shops;
    return shops.filter((s) => norm(s.name).includes(q) || norm(s.id).includes(q));
  }, [shops, editShopSearch]);

  async function loadShops() {
    setErr("");
    setMsg("");
    setLoadingShops(true);
    try {
      const qy = query(collection(db, "clients"), orderBy("createdAt", "desc"));
      const snap = await getDocs(qy);
      setShops(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (e) {
      console.error(e);
      setErr(e?.message || "Failed to load shops");
    } finally {
      setLoadingShops(false);
    }
  }

  async function loadUsers() {
    setLoadingUsers(true);
    try {
      const qy = query(collection(db, "users"), orderBy("createdAt", "desc"));
      const snap = await getDocs(qy);
      setAllUsers(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (e) {
      console.error(e);
      setErr(e?.message || "Failed to load users");
    } finally {
      setLoadingUsers(false);
    }
  }

  useEffect(() => {
    loadShops();
  }, []);

  useEffect(() => {
    if (tab === "users") loadUsers();
  }, [tab]);

  // Close edit modal on ESC
  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Escape") {
        setEditOpen(false);
        setShopEditOpen(false);
      }
    }
    if (editOpen || shopEditOpen) window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editOpen, shopEditOpen]);

  // Before the early return: hooks must run in the same order on every render.
  const selectedShopNames = useMemo(() => {
    if (!selectedShopIds.length) return "None";
    return selectedShopIds.map((id) => shopsById[id]?.name || id).join(", ");
  }, [selectedShopIds, shopsById]);

  if (!isSuperAdmin) {
    return (
      <div className="p-6 text-slate-100">
        <div className="text-xl font-semibold">Access denied</div>
        <div className="opacity-80 text-sm mt-1">
          This page is only for <b>super_admin</b>.
        </div>
      </div>
    );
  }

  // -----------------------------
  // Create Shop
  // -----------------------------
  async function handleCreateShop(e) {
    e.preventDefault();
    setErr("");
    setMsg("");

    const id = String(shopId || "").trim();
    const name = String(shopName || "").trim();
    const currencyInput = String(shopCurrency || "").trim() || "INR";
    const resolvedShopType = normalizeShopType(shopType);
    const currencyDecimals = clampCurrencyDecimals(
      shopCurrencyDecimals,
      defaultDecimalsForCurrency(currencyInput)
    );

    if (!id || !name) {
      setErr("Shop ID and Name are required.");
      return;
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
      setErr("Shop ID can use letters, numbers, _ and - only.");
      return;
    }

    setCreatingShop(true);
    try {
      const defaults = defaultClientSettings(currencyInput);

      await setDoc(doc(db, "clients", id), {
        clientId: id,
        name,
        currency: defaults.currency,
        currencyDecimals,
        shop_type: resolvedShopType,

        // ✅ NEW DEFAULT SETTINGS
        warehouses: defaults.warehouses,
        invoice: defaults.invoice,
        tax: defaults.tax,
        discount: defaults.discount,

        // ✅ Add status field for edit feature
        isActive: true,

        createdAt: Date.now(),
        createdBy: user?.uid || null,
      });

      setShopId("");
      setShopName("");
      setShopCurrency("INR");
      setShopCurrencyDecimals(defaultDecimalsForCurrency("INR"));
      setShopType(DEFAULT_SHOP_TYPE);
      setMsg(`✅ Shop created: ${name}`);
      await loadShops();
    } catch (e2) {
      console.error(e2);
      setErr(e2?.message || "Failed to create shop");
    } finally {
      setCreatingShop(false);
    }
  }

  // -----------------------------
  // SHOP EDIT (NEW)
  // -----------------------------
  function openEditShop(s) {
    setErr("");
    setMsg("");
    setEditingShop(s);
    const currency = String(s?.currency || "INR").trim().toUpperCase();
    setShopEditForm({
      name: String(s?.name || "").trim(),
      currency,
      currencyDecimals: resolveCurrencyDecimals(s, currency),
      shop_type: normalizeShopType(s?.shop_type),
      isActive: s?.isActive === false ? false : true,
    });
    setTxnResetMode("all");
    setTxnResetFrom("");
    setTxnResetTo("");
    setResetConfirmText("");
    setResetProgress("");
    setShopEditOpen(true);
  }

  async function runShopTransactionReset() {
    if (!editingShop?.id || !isSuperAdmin) return;
    const shopId = editingShop.id;
    const phrase = shopResetConfirmPhrase(shopId);
    if (String(resetConfirmText || "").trim() !== phrase) {
      setErr(`Type ${phrase} to confirm transaction reset.`);
      return;
    }

    const mode = txnResetMode === "range" ? "range" : "all";
    if (mode === "range") {
      const from = String(txnResetFrom || "").slice(0, 10);
      const to = String(txnResetTo || txnResetFrom || "").slice(0, 10);
      if (!from || !to) {
        setErr("Select from and to dates for range reset.");
        return;
      }
    }

    const ok = window.confirm(
      mode === "range"
        ? `Delete transactional data for shop "${shopId}" from ${txnResetFrom} to ${txnResetTo || txnResetFrom}? This cannot be undone.`
        : `Delete ALL transactional data for shop "${shopId}"? Masters (parties, banks, inventory, terminals, delivery boys) are kept. This cannot be undone.`
    );
    if (!ok) return;

    setErr("");
    setMsg("");
    setResetBusy(true);
    setResetProgress("Starting transaction reset…");
    try {
      const result = await resetShopTransactions({
        clientId: shopId,
        mode,
        fromDate: txnResetFrom,
        toDate: txnResetTo || txnResetFrom,
        onProgress: setResetProgress,
      });
      const leftoverNote =
        result.remainingTotal == null
          ? ""
          : result.remainingTotal > 0
            ? ` Warning: ${result.remainingTotal} transactional docs still remain.`
            : " Verified: 0 transactional docs remain.";
      setMsg(
        `Transaction reset done for ${shopId}: ${result.total} documents removed.${leftoverNote}`
      );
      setResetConfirmText("");
      setResetProgress("");
    } catch (e) {
      console.error(e);
      setErr(e?.message || "Transaction reset failed.");
      setResetProgress("");
    } finally {
      setResetBusy(false);
    }
  }

  async function runShopMasterReset() {
    if (!editingShop?.id || !isSuperAdmin) return;
    const shopId = editingShop.id;
    const phrase = shopResetConfirmPhrase(shopId);
    if (String(resetConfirmText || "").trim() !== phrase) {
      setErr(`Type ${phrase} to confirm master reset.`);
      return;
    }

    const ok = window.confirm(
      `MASTER RESET shop "${shopId}"?\n\nDeletes ALL transactions and ALL masters (parties, banks, inventory, terminals, delivery boys).\nThe shop profile itself is kept.\n\nThis cannot be undone.`
    );
    if (!ok) return;

    setErr("");
    setMsg("");
    setResetBusy(true);
    setResetProgress("Starting master reset…");
    try {
      const result = await resetShopMaster({
        clientId: shopId,
        onProgress: setResetProgress,
      });
      const leftoverNote =
        result.remainingTotal > 0
          ? ` Warning: ${result.remainingTotal} docs still remain.`
          : " Verified: shop operational data cleared.";
      setMsg(
        `Master reset done for ${shopId}: ${result.total} documents removed.${leftoverNote}`
      );
      setResetConfirmText("");
      setResetProgress("");
    } catch (e) {
      console.error(e);
      setErr(e?.message || "Master reset failed.");
      setResetProgress("");
    } finally {
      setResetBusy(false);
    }
  }

  async function saveShopEdits() {
    if (!editingShop?.id) return;

    setErr("");
    setMsg("");

    const id = editingShop.id;
    const name = String(shopEditForm.name || "").trim();
    const currency = String(shopEditForm.currency || "").trim().toUpperCase();
    const currencyDecimals = clampCurrencyDecimals(
      shopEditForm.currencyDecimals,
      defaultDecimalsForCurrency(currency)
    );
    const resolvedShopType = normalizeShopType(shopEditForm.shop_type);

    if (!name) return setErr("Shop name is required.");
    if (!currency) return setErr("Currency is required.");

    setSavingShopEdit(true);
    try {
      await updateDoc(doc(db, "clients", id), {
        name,
        currency,
        currencyDecimals,
        shop_type: resolvedShopType,
        isActive: Boolean(shopEditForm.isActive),
        updatedAt: Date.now(),
        updatedBy: user?.uid || null,
      });

      // ✅ Update local list instantly
      setShops((prev) =>
        prev.map((x) =>
          x.id === id
            ? {
                ...x,
                name,
                currency,
                currencyDecimals,
                shop_type: resolvedShopType,
                isActive: Boolean(shopEditForm.isActive),
              }
            : x
        )
      );

      setMsg("✅ Shop updated.");
      setShopEditOpen(false);
      setEditingShop(null);

      // optional safety reload
      await loadShops();
    } catch (e) {
      console.error(e);
      setErr(e?.message || "Failed to update shop.");
    } finally {
      setSavingShopEdit(false);
    }
  }

  // -----------------------------
  // Create User
  // -----------------------------
  async function handleCreateUser(e) {
    e.preventDefault();
    setErr("");
    setMsg("");

    const email = String(newEmail || "").trim().toLowerCase();
    const password = String(newPassword || "");
    const roleToSet =
      newRole === "partner"
        ? "partner"
        : newRole === "staff"
          ? "staff"
          : newRole === "shop_admin"
            ? "shop_admin"
            : "admin";
    const name = String(newName || "").trim();

    if (!email || !password) {
      setErr("Email and Password are required.");
      return;
    }
    if (password.length < 6) {
      setErr("Password must be at least 6 characters.");
      return;
    }
    if (!selectedShopIds.length) {
      setErr("Please assign at least 1 shop.");
      return;
    }
    if (roleToSet === "staff" && selectedShopIds.length !== 1) {
      setErr("Staff users must be assigned to exactly 1 shop.");
      return;
    }
    if (roleToSet === "shop_admin" && selectedShopIds.length !== 1) {
      setErr("Shop admin users must be assigned to exactly 1 shop.");
      return;
    }

    setCreatingUser(true);
    try {
      const secondaryAuth = getSecondaryAuth();
      const cred = await createUserWithEmailAndPassword(
        secondaryAuth,
        email,
        password
      );
      const uid = cred.user.uid;

      await setDoc(doc(db, "users", uid), {
        uid,
        email,
        name: name || email.split("@")[0],
        role: roleToSet,
        assignedShops: selectedShopIds,
        createdBy: user?.uid || null,
        createdAt: Date.now(),
        isActive: true,
      });

      await signOut(secondaryAuth);

      setNewName("");
      setNewEmail("");
      setNewPassword("");
      setNewRole("admin");
      setSelectedShopIds([]);
      setMsg(`✅ User created: ${email} (${roleToSet})`);

      await loadUsers();
    } catch (e2) {
      console.error(e2);
      setErr(e2?.message || "Failed to create user");
    } finally {
      setCreatingUser(false);
    }
  }

  // -----------------------------
  // Disable / Enable user (Firestore-only)
  // -----------------------------
  async function toggleUserActive(targetUid, nextActive) {
    setErr("");
    setMsg("");
    try {
      if (targetUid === user?.uid && nextActive === false) {
        setErr("You cannot disable your own super admin account.");
        return;
      }

      await updateDoc(doc(db, "users", targetUid), {
        isActive: nextActive,
        updatedAt: Date.now(),
        updatedBy: user?.uid || null,
      });

      setMsg(`✅ User ${nextActive ? "enabled" : "disabled"}.`);
      await loadUsers();
    } catch (e) {
      console.error(e);
      setErr(e?.message || "Failed to update user status");
    }
  }

  function toggleShopSelection(id) {
    setSelectedShopIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      return [...prev, id];
    });
  }

  // -----------------------------
  // EDIT USER
  // -----------------------------
  function openEditUser(u) {
    setErr("");
    setMsg("");
    setEditingUser(u);

    setEditForm({
      name: String(u?.name || "").trim(),
      role: u?.role || "admin",
      isActive: u?.isActive === false ? false : true,
      assignedShops: Array.isArray(u?.assignedShops) ? u.assignedShops : [],
      shopMoney: u?.shopMoney === true,
    });

    setEditShopSearch("");
    setEditOpen(true);
  }

  function toggleEditShop(id) {
    setEditForm((prev) => {
      const cur = Array.isArray(prev.assignedShops) ? prev.assignedShops : [];
      if (cur.includes(id)) {
        return { ...prev, assignedShops: cur.filter((x) => x !== id) };
      }
      return { ...prev, assignedShops: [...cur, id] };
    });
  }

  async function saveUserEdits() {
    if (!editingUser?.id) return;

    setErr("");
    setMsg("");

    const uid = editingUser.id;
    const name = String(editForm.name || "").trim();

    // safety: prevent disabling yourself
    if (uid === user?.uid && editForm.isActive === false) {
      setErr("You cannot disable your own super admin account.");
      return;
    }

    // optional safety: prevent changing your own role
    if (uid === user?.uid && editForm.role !== editingUser.role) {
      setErr("You cannot change your own role.");
      return;
    }

    if (!Array.isArray(editForm.assignedShops) || editForm.assignedShops.length === 0) {
      setErr("Assign at least 1 shop to this user.");
      return;
    }
    if (editForm.role === "staff" && editForm.assignedShops.length !== 1) {
      setErr("Staff users must be assigned to exactly 1 shop.");
      return;
    }
    if (editForm.role === "shop_admin" && editForm.assignedShops.length !== 1) {
      setErr("Shop admin users must be assigned to exactly 1 shop.");
      return;
    }

    setSavingEdit(true);
    try {
      await updateDoc(doc(db, "users", uid), {
        name: name || (editingUser.email ? editingUser.email.split("@")[0] : "User"),
        role: editForm.role, // admin | shop_admin | partner | staff | super_admin
        isActive: editForm.isActive,
        assignedShops: editForm.assignedShops,
        // Shop page (Basic shops): staff allowed to enter the shop's money (payouts, transfers, counts, Z-report).
        shopMoney: editForm.role === "staff" && editForm.shopMoney === true,
        updatedAt: Date.now(),
        updatedBy: user?.uid || null,
      });

      setMsg("✅ User updated.");
      setEditOpen(false);
      setEditingUser(null);
      await loadUsers();
    } catch (e) {
      console.error(e);
      setErr(e?.message || "Failed to update user.");
    } finally {
      setSavingEdit(false);
    }
  }

  return (
    <div className="p-4 md:p-6 text-slate-100">
      <div className="text-2xl font-semibold mb-1">Super Admin</div>
      <div className="text-sm opacity-80 mb-5">
        Multi-tenant shop + user management (RBAC)
      </div>

      <div className="flex gap-2 mb-5 flex-wrap">
        <button
          className={`px-4 py-2 rounded border ${
            tab === "shops"
              ? "bg-slate-800 border-slate-700"
              : "border-slate-800 hover:bg-slate-900"
          }`}
          onClick={() => setTab("shops")}
        >
          Shop Management
        </button>
        <button
          className={`px-4 py-2 rounded border ${
            tab === "users"
              ? "bg-slate-800 border-slate-700"
              : "border-slate-800 hover:bg-slate-900"
          }`}
          onClick={() => setTab("users")}
        >
          User Management
        </button>
        <button
          className={`px-4 py-2 rounded border ${
            tab === "licences"
              ? "bg-slate-800 border-slate-700"
              : "border-slate-800 hover:bg-slate-900"
          }`}
          onClick={() => setTab("licences")}
        >
          POS Licences
        </button>
      </div>

      {err && (
        <div className="mb-4 text-sm text-red-200 bg-red-950/40 border border-red-900 rounded-xl p-2">
          {err}
        </div>
      )}
      {msg && (
        <div className="mb-4 text-sm text-emerald-200 bg-emerald-950/30 border border-emerald-900/40 rounded-xl p-2">
          {msg}
        </div>
      )}

      {tab === "licences" && <PosLicences />}

      {/* SHOPS TAB */}
      {tab === "shops" && (
        <div className="grid lg:grid-cols-2 gap-6">
          {/* Create Shop */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <div className="font-semibold mb-3">Create New Shop</div>
            <form onSubmit={handleCreateShop} className="space-y-3">
              <div>
                <div className="text-xs opacity-80 mb-1">Client ID (shop id)</div>
                <input
                  className="w-full p-2 rounded bg-slate-950 border border-slate-800"
                  value={shopId}
                  onChange={(e) => setShopId(e.target.value)}
                  placeholder="shop_001"
                />
              </div>

              <div>
                <div className="text-xs opacity-80 mb-1">Shop Name</div>
                <input
                  className="w-full p-2 rounded bg-slate-950 border border-slate-800"
                  value={shopName}
                  onChange={(e) => setShopName(e.target.value)}
                  placeholder="My Shop"
                />
              </div>

              <div>
                <div className="text-xs opacity-80 mb-1">Shop Type</div>
                <select
                  className="h-10 w-full rounded bg-slate-950 border border-slate-800 px-2 text-sm"
                  value={normalizeShopType(shopType)}
                  onChange={(e) => setShopType(normalizeShopType(e.target.value))}
                >
                  {SHOP_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="text-xs opacity-80 mb-1">Currency</div>
                  <input
                    className="w-full p-2 rounded bg-slate-950 border border-slate-800"
                    value={shopCurrency}
                    onChange={(e) => {
                      const currency = e.target.value;
                      setShopCurrency(currency);
                      setShopCurrencyDecimals(defaultDecimalsForCurrency(currency));
                    }}
                    placeholder="INR, BHD, AED..."
                  />
                </div>
                <div>
                  <div className="text-xs opacity-80 mb-1">Decimal places</div>
                  <select
                    className="h-10 w-full rounded bg-slate-950 border border-slate-800 px-2 text-sm"
                    value={clampCurrencyDecimals(
                      shopCurrencyDecimals,
                      defaultDecimalsForCurrency(shopCurrency)
                    )}
                    onChange={(e) =>
                      setShopCurrencyDecimals(clampCurrencyDecimals(e.target.value))
                    }
                  >
                    {Array.from(
                      { length: MAX_CURRENCY_DECIMALS - MIN_CURRENCY_DECIMALS + 1 },
                      (_, i) => MIN_CURRENCY_DECIMALS + i
                    ).map((d) => (
                      <option key={d} value={d}>
                        {d} — {moneyPreviewSample(d)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="text-xs opacity-70">
                ✅ This will auto-create defaults: Warehouses + Invoice settings + Tax/Discount.
                Amounts use {shopCurrency || "CUR"}{" "}
                {moneyPreviewSample(
                  clampCurrencyDecimals(
                    shopCurrencyDecimals,
                    defaultDecimalsForCurrency(shopCurrency)
                  )
                )}
                .
              </div>

              <button
                disabled={creatingShop}
                className="bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-4 py-2 rounded"
              >
                {creatingShop ? "Creating…" : "Create Shop"}
              </button>
            </form>
          </div>

          {/* Searchable Shops */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
              <div className="font-semibold">Search Shops</div>
              <input
                className="w-full sm:w-64 p-2 rounded bg-slate-950 border border-slate-800 text-sm"
                value={shopSearch}
                onChange={(e) => setShopSearch(e.target.value)}
                placeholder="Search by name / id…"
              />
            </div>

            {loadingShops ? (
              <div className="opacity-80">Loading…</div>
            ) : (
              <div className="space-y-2">
                {shops.length === 0 && (
                  <div className="opacity-70 text-sm">No shops yet.</div>
                )}

                <div className="text-xs opacity-60">
                  Showing {Math.min(filteredShopsForAll.length, 20)} of{" "}
                  {filteredShopsForAll.length}
                </div>

                {filteredShopsForAll.slice(0, 20).map((s) => (
                  <div
                    key={s.id}
                    className="p-3 rounded border border-slate-800 bg-slate-950"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-semibold truncate">
                          {s.name || "Unnamed Shop"}
                        </div>
                        <div className="text-xs opacity-70 truncate">
                          Currency: {s.currency || "-"} (
                          {moneyPreviewSample(resolveCurrencyDecimals(s, s.currency))}
                          ) • Type: {shopTypeLabel(s.shop_type)} • ID: {s.id} •
                          Warehouses:{" "}
                          {Array.isArray(s.warehouses) ? s.warehouses.length : 0}
                        </div>

                        <div className="text-xs mt-1">
                          Status:{" "}
                          <span className={s.isActive === false ? "text-red-400" : "text-emerald-400"}>
                            {s.isActive === false ? "Inactive" : "Active"}
                          </span>
                        </div>
                      </div>

                      <button
                        onClick={() => openEditShop(s)}
                        className="px-3 py-1.5 text-xs rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 shrink-0"
                      >
                        Edit
                      </button>
                    </div>
                  </div>
                ))}

                {filteredShopsForAll.length > 20 ? (
                  <div className="text-xs opacity-60">
                    Too many results — refine your search.
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}

      {/* USERS TAB */}
      {tab === "users" && (
        <div className="grid lg:grid-cols-2 gap-6">
          {/* Create User */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <div className="font-semibold mb-3">Create New User</div>
            <form onSubmit={handleCreateUser} className="space-y-3">
              <div>
                <div className="text-xs opacity-80 mb-1">Name</div>
                <input
                  className="w-full p-2 rounded bg-slate-950 border border-slate-800"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Eg: Manager / Accountant / Staff name"
                />
              </div>

              <div>
                <div className="text-xs opacity-80 mb-1">Email</div>
                <input
                  className="w-full p-2 rounded bg-slate-950 border border-slate-800"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="user@email.com"
                />
              </div>

              <div>
                <div className="text-xs opacity-80 mb-1">Password</div>
                <input
                  type="password"
                  className="w-full p-2 rounded bg-slate-950 border border-slate-800"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Temporary password"
                />
              </div>

              <div>
                <div className="text-xs opacity-80 mb-1">Role</div>
                <select
                  className="w-full p-2 rounded bg-slate-950 border border-slate-800"
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value)}
                >
                  <option value="admin">admin</option>
                  <option value="shop_admin">shop_admin</option>
                  <option value="partner">partner</option>
                  <option value="staff">staff</option>
                </select>
              </div>

              {/* Searchable Assign Shops */}
              <div>
                <div className="flex items-center justify-between mb-2 gap-3 flex-wrap">
                  <div className="text-xs opacity-80">Assign Shops</div>
                  <input
                    className="w-full sm:w-64 p-2 rounded bg-slate-950 border border-slate-800 text-sm"
                    value={assignShopSearch}
                    onChange={(e) => setAssignShopSearch(e.target.value)}
                    placeholder="Search shops to assign…"
                  />
                </div>

                <div className="max-h-56 overflow-auto rounded border border-slate-800 bg-slate-950 p-2 space-y-2">
                  {loadingShops ? (
                    <div className="opacity-70 text-sm p-2">Loading shops…</div>
                  ) : shops.length === 0 ? (
                    <div className="opacity-70 text-sm p-2">
                      No shops found. Create a shop first.
                    </div>
                  ) : (
                    filteredShopsForAssign.slice(0, 50).map((s) => (
                      <label
                        key={s.id}
                        className="flex items-center gap-2 text-sm p-2 rounded hover:bg-slate-900 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={selectedShopIds.includes(s.id)}
                          onChange={() => toggleShopSelection(s.id)}
                        />
                        <span className="font-medium">{s.name || s.id}</span>
                        <span className="text-xs opacity-60">• {s.currency || ""}</span>
                      </label>
                    ))
                  )}
                </div>

                {filteredShopsForAssign.length > 50 ? (
                  <div className="text-xs opacity-60 mt-2">
                    Too many shops — refine search to assign.
                  </div>
                ) : null}

                <div className="text-xs opacity-70 mt-2">
                  Selected: <span className="opacity-90">{selectedShopNames}</span>
                </div>
              </div>

              <button
                disabled={creatingUser || loadingShops || shops.length === 0}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2 rounded"
              >
                {creatingUser ? "Creating…" : "Create User"}
              </button>
            </form>

            {/* Existing Users (LIMIT 5) */}
            <div className="mt-6 bg-slate-950 border border-slate-800 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
                <div className="font-semibold">Existing Users</div>
                <button
                  onClick={loadUsers}
                  className="px-3 py-1.5 text-xs rounded bg-slate-800 hover:bg-slate-700 border border-slate-700"
                >
                  Refresh
                </button>
              </div>

              <input
                className="w-full p-2 rounded bg-slate-900 border border-slate-800 text-sm mb-3"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search users by name / email / role…"
              />

              {loadingUsers ? (
                <div className="opacity-70 text-sm">Loading users…</div>
              ) : filteredUsers.length === 0 ? (
                <div className="opacity-70 text-sm">No users found.</div>
              ) : (
                <div className="space-y-2">
                  <div className="text-xs opacity-60">
                    Showing {Math.min(filteredUsers.length, 5)} of {filteredUsers.length}
                  </div>

                  {filteredUsers.slice(0, 5).map((u) => {
                    const shopNames =
                      Array.isArray(u.assignedShops) && u.assignedShops.length
                        ? u.assignedShops.map((id) => shopsById[id]?.name || id).join(", ")
                        : "—";

                    return (
                      <div
                        key={u.id}
                        className="p-3 rounded border border-slate-800 bg-slate-900"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="font-medium truncate">
                              {u.name || u.email || u.id}
                            </div>
                            <div className="text-xs opacity-80 truncate">{u.email || ""}</div>

                            <div className="text-xs opacity-80 mt-1">
                              Role: <b>{u.role || "-"}</b>
                            </div>

                            <div className="text-xs opacity-70 mt-1 truncate">
                              Shops: {shopNames}
                            </div>

                            <div className="text-xs mt-1">
                              Status:{" "}
                              <span
                                className={
                                  u.isActive === false ? "text-red-400" : "text-emerald-400"
                                }
                              >
                                {u.isActive === false ? "Disabled" : "Active"}
                              </span>
                            </div>
                          </div>

                          <div className="flex gap-2 shrink-0 flex-wrap justify-end">
                            <button
                              onClick={() => openEditUser(u)}
                              className="px-3 py-1 text-xs rounded bg-slate-800 hover:bg-slate-700 border border-slate-700"
                            >
                              Edit
                            </button>

                            <button
                              onClick={() => toggleUserActive(u.id, u.isActive === false)}
                              className={`px-3 py-1 text-xs rounded ${
                                u.isActive === false
                                  ? "bg-emerald-600 hover:bg-emerald-700"
                                  : "bg-red-600 hover:bg-red-700"
                              }`}
                            >
                              {u.isActive === false ? "Enable" : "Disable"}
                            </button>

                            <button
                              disabled
                              className="px-3 py-1 text-xs rounded bg-slate-700 opacity-50 cursor-not-allowed"
                            >
                              Reset Password
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {filteredUsers.length > 5 ? (
                    <div className="text-xs opacity-60">
                      Too many results — refine your user search.
                    </div>
                  ) : null}
                </div>
              )}

              <div className="text-xs opacity-70 mt-3">
                Tip: You cannot disable your own super admin account.
              </div>
            </div>
          </div>

          {/* Notes */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <div className="font-semibold mb-2">Notes</div>
            <ul className="text-sm opacity-80 list-disc pl-5 space-y-2">
              <li>
                Disable/Enable is stored in Firestore as <code>isActive</code>.
              </li>
              <li>Firestore rules block disabled users completely.</li>
              <li>Edit user updates: name, role, assigned shops, status.</li>
              <li>Next Phase: Reset password using Cloud Function (secure).</li>
            </ul>
          </div>
        </div>
      )}

      {/* ✅ EDIT SHOP MODAL (NEW) */}
      {shopEditOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
          <div
            className="absolute inset-0 bg-black/60"
            onClick={() => setShopEditOpen(false)}
          />

          <div className="relative w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl">
            <div className="p-4 border-b border-slate-800 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-lg font-semibold truncate">Edit Shop</div>
                <div className="text-xs text-slate-400 truncate">
                  Shop ID: <b>{editingShop?.id || "-"}</b> (read-only)
                </div>
              </div>

              <button
                onClick={() => setShopEditOpen(false)}
                className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800"
              >
                Close
              </button>
            </div>

            <div className="p-4 space-y-4">
              <div>
                <div className="text-xs opacity-80 mb-1">Shop Name</div>
                <input
                  className="w-full p-2 rounded bg-slate-900 border border-slate-800"
                  value={shopEditForm.name}
                  onChange={(e) =>
                    setShopEditForm((p) => ({ ...p, name: e.target.value }))
                  }
                  placeholder="Shop name"
                />
              </div>

              <div>
                <div className="text-xs opacity-80 mb-1">Shop Type</div>
                <select
                  className="h-10 w-full rounded bg-slate-900 border border-slate-800 px-2 text-sm"
                  value={normalizeShopType(shopEditForm.shop_type)}
                  onChange={(e) =>
                    setShopEditForm((p) => ({
                      ...p,
                      shop_type: normalizeShopType(e.target.value),
                    }))
                  }
                >
                  {SHOP_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="text-xs opacity-80 mb-1">Currency</div>
                  <input
                    className="w-full p-2 rounded bg-slate-900 border border-slate-800"
                    value={shopEditForm.currency}
                    onChange={(e) => {
                      const currency = e.target.value;
                      setShopEditForm((p) => ({
                        ...p,
                        currency,
                        currencyDecimals: defaultDecimalsForCurrency(currency),
                      }));
                    }}
                    placeholder="INR, BHD, AED..."
                  />
                </div>

                <div>
                  <div className="text-xs opacity-80 mb-1">Decimal places</div>
                  <select
                    className="h-10 w-full rounded bg-slate-900 border border-slate-800 px-2 text-sm"
                    value={clampCurrencyDecimals(
                      shopEditForm.currencyDecimals,
                      defaultDecimalsForCurrency(shopEditForm.currency)
                    )}
                    onChange={(e) =>
                      setShopEditForm((p) => ({
                        ...p,
                        currencyDecimals: clampCurrencyDecimals(e.target.value),
                      }))
                    }
                  >
                    {Array.from(
                      { length: MAX_CURRENCY_DECIMALS - MIN_CURRENCY_DECIMALS + 1 },
                      (_, i) => MIN_CURRENCY_DECIMALS + i
                    ).map((d) => (
                      <option key={d} value={d}>
                        {d} — {moneyPreviewSample(d)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={shopEditForm.isActive}
                  onChange={(e) =>
                    setShopEditForm((p) => ({ ...p, isActive: e.target.checked }))
                  }
                />
                <span className="text-sm">
                  Active (unchecked = Inactive)
                </span>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  onClick={() => setShopEditOpen(false)}
                  className="rounded-xl border border-slate-800 bg-slate-900 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800"
                  disabled={resetBusy}
                >
                  Cancel
                </button>

                <button
                  disabled={savingShopEdit || resetBusy}
                  onClick={saveShopEdits}
                  className="rounded-xl bg-white text-slate-950 hover:opacity-90 px-4 py-2 text-sm font-semibold disabled:opacity-60"
                >
                  {savingShopEdit ? "Saving…" : "Save Changes"}
                </button>
              </div>

              <div className="text-[11px] text-slate-400">
                Note: Shop ID cannot be changed. Name/Currency/Status only.
              </div>

              {isSuperAdmin ? (
                <div className="mt-2 space-y-3 rounded-2xl border border-red-900/60 bg-red-950/20 p-4">
                  <div>
                    <div className="text-sm font-semibold text-red-200">
                      Danger zone — shop data reset
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      Super admin only. Affects this shop ({editingShop?.id}) only.
                      Type <b>{shopResetConfirmPhrase(editingShop?.id)}</b> to enable
                      reset actions.
                    </p>
                  </div>

                  <div>
                    <div className="text-xs opacity-80 mb-1">Confirmation</div>
                    <input
                      className="w-full rounded bg-slate-900 border border-slate-800 p-2 text-sm"
                      value={resetConfirmText}
                      onChange={(e) => setResetConfirmText(e.target.value)}
                      placeholder={shopResetConfirmPhrase(editingShop?.id)}
                      disabled={resetBusy}
                      autoComplete="off"
                    />
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-3">
                    <div className="text-sm font-medium text-slate-200">
                      Transaction reset
                    </div>
                    <p className="text-xs text-slate-500">
                      Deletes sales, purchases, payments, transfers, shifts, Z-reports,
                      daily reports, external bills/collections, etc. Keeps masters.
                    </p>
                    <div className="flex flex-wrap gap-4 text-sm">
                      <label className="inline-flex items-center gap-2">
                        <input
                          type="radio"
                          name="txnResetMode"
                          checked={txnResetMode === "all"}
                          onChange={() => setTxnResetMode("all")}
                          disabled={resetBusy}
                        />
                        All transactions
                      </label>
                      <label className="inline-flex items-center gap-2">
                        <input
                          type="radio"
                          name="txnResetMode"
                          checked={txnResetMode === "range"}
                          onChange={() => setTxnResetMode("range")}
                          disabled={resetBusy}
                        />
                        Selected date / range
                      </label>
                    </div>
                    {txnResetMode === "range" ? (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="block text-xs text-slate-400">
                          From
                          <div className="mt-1 rounded bg-slate-900 border border-slate-800">
                            <DateInput
                              value={txnResetFrom}
                              onChange={(event) =>
                                setTxnResetFrom(event.target.value)
                              }
                              disabled={resetBusy}
                              className="w-full"
                            />
                          </div>
                        </label>
                        <label className="block text-xs text-slate-400">
                          To
                          <div className="mt-1 rounded bg-slate-900 border border-slate-800">
                            <DateInput
                              value={txnResetTo}
                              onChange={(event) =>
                                setTxnResetTo(event.target.value)
                              }
                              disabled={resetBusy}
                              className="w-full"
                            />
                          </div>
                        </label>
                      </div>
                    ) : null}
                    <button
                      type="button"
                      disabled={resetBusy}
                      onClick={runShopTransactionReset}
                      className="rounded-xl border border-amber-700/70 bg-amber-950/40 px-4 py-2 text-sm font-semibold text-amber-100 hover:bg-amber-950/70 disabled:opacity-60"
                    >
                      {resetBusy ? "Working…" : "Run transaction reset"}
                    </button>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-3">
                    <div className="text-sm font-medium text-slate-200">
                      Master reset
                    </div>
                    <p className="text-xs text-slate-500">
                      Full wipe for this shop: all transactions plus parties, bank
                      accounts, inventory, terminals, and delivery boys. Shop profile
                      remains.
                    </p>
                    <button
                      type="button"
                      disabled={resetBusy}
                      onClick={runShopMasterReset}
                      className="rounded-xl border border-red-700/70 bg-red-950/50 px-4 py-2 text-sm font-semibold text-red-100 hover:bg-red-950/80 disabled:opacity-60"
                    >
                      {resetBusy ? "Working…" : "Run master reset"}
                    </button>
                  </div>

                  {resetProgress ? (
                    <div className="text-xs text-slate-400">{resetProgress}</div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* EDIT USER MODAL */}
      {editOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
          <div
            className="absolute inset-0 bg-black/60"
            onClick={() => setEditOpen(false)}
          />

          <div
            ref={editModalRef}
            className="relative w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl max-h-[85vh] overflow-auto"
          >
            <div className="p-4 border-b border-slate-800 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-lg font-semibold truncate">Edit User</div>
                <div className="text-xs text-slate-400 truncate">
                  {editingUser?.email || editingUser?.id || ""}
                </div>
              </div>

              <button
                onClick={() => setEditOpen(false)}
                className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800"
              >
                Close
              </button>
            </div>

            <div className="p-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="text-xs opacity-80 mb-1">Name</div>
                  <input
                    className="w-full p-2 rounded bg-slate-900 border border-slate-800"
                    value={editForm.name}
                    onChange={(e) => setEditForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="User name"
                  />
                </div>

                <div>
                  <div className="text-xs opacity-80 mb-1">Role</div>
                  <select
                    className="w-full p-2 rounded bg-slate-900 border border-slate-800"
                    value={editForm.role}
                    onChange={(e) => setEditForm((p) => ({ ...p, role: e.target.value }))}
                    disabled={editingUser?.id === user?.uid}
                  >
                    <option value="admin">admin</option>
                    <option value="shop_admin">shop_admin</option>
                    <option value="partner">partner</option>
                    <option value="staff">staff</option>
                    <option value="super_admin">super_admin</option>
                  </select>
                  {editingUser?.id === user?.uid ? (
                    <div className="text-[11px] text-amber-300/80 mt-1">
                      You cannot change your own role.
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 flex-wrap">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={editForm.isActive}
                    onChange={(e) =>
                      setEditForm((p) => ({ ...p, isActive: e.target.checked }))
                    }
                    disabled={editingUser?.id === user?.uid}
                  />
                  Active (unchecked = Disabled)
                </label>

                {editingUser?.id === user?.uid ? (
                  <div className="text-[11px] text-amber-300/80">
                    You cannot disable your own account.
                  </div>
                ) : null}
              </div>

              {/* Assign shops */}
              <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-3">
                <div className="flex items-center justify-between gap-3 flex-wrap mb-2">
                  <div className="text-sm font-semibold">Assigned Shops</div>
                  <input
                    className="w-full sm:w-64 p-2 rounded bg-slate-950 border border-slate-800 text-sm"
                    value={editShopSearch}
                    onChange={(e) => setEditShopSearch(e.target.value)}
                    placeholder="Search shops…"
                  />
                </div>

                <div className="max-h-60 overflow-auto rounded border border-slate-800 bg-slate-950 p-2 space-y-2">
                  {loadingShops ? (
                    <div className="opacity-70 text-sm p-2">Loading shops…</div>
                  ) : shops.length === 0 ? (
                    <div className="opacity-70 text-sm p-2">No shops found.</div>
                  ) : (
                    filteredShopsForEdit.slice(0, 80).map((s) => (
                      <label
                        key={s.id}
                        className="flex items-center gap-2 text-sm p-2 rounded hover:bg-slate-900 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={editForm.assignedShops.includes(s.id)}
                          onChange={() => toggleEditShop(s.id)}
                        />
                        <span className="font-medium">{s.name || s.id}</span>
                        <span className="text-xs opacity-60">• {s.currency || ""}</span>
                      </label>
                    ))
                  )}
                </div>

                <div className="text-xs opacity-70 mt-2">
                  Selected:{" "}
                  <span className="opacity-90">
                    {editForm.assignedShops.length
                      ? editForm.assignedShops.map((id) => shopsById[id]?.name || id).join(", ")
                      : "None"}
                  </span>
                </div>
              </div>

              {editForm.role === "staff" ? (
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input
                    type="checkbox"
                    checked={editForm.shopMoney === true}
                    onChange={(e) => setEditForm((prev) => ({ ...prev, shopMoney: e.target.checked }))}
                  />
                  Shop page — Basic shop: enters the day (Z-report, payouts, transfers, counts) · GTCT POS shop: sees the day the POS sent · both: purchase orders
                </label>
              ) : null}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  onClick={() => setEditOpen(false)}
                  className="rounded-xl border border-slate-800 bg-slate-900 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800"
                >
                  Cancel
                </button>

                <button
                  disabled={savingEdit}
                  onClick={saveUserEdits}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-sm font-semibold disabled:opacity-60"
                >
                  {savingEdit ? "Saving…" : "Save Changes"}
                </button>
              </div>

              <div className="text-[11px] text-slate-400">
                Note: user must have at least 1 assigned shop.
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
