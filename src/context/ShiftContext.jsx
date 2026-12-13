import { useCallback, useEffect, useMemo, useState } from "react";
import {
  collection,
  deleteField,
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
} from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "./AuthContext";
import { useClient } from "./ClientContext";
import {
  buildTransactionPayload,
  toBusinessDate,
} from "../utils/transactionContract";
import { ShiftContext } from "./shift-context";

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toCents(value) {
  return Math.round(num(value) * 100);
}

function todayYYYYMMDD() {
  const date = new Date();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

const UNSAVED_WORK_KEY = "gtct_unsaved_work";
const SELECTED_SHIFT_KEY = "gtct_selected_shift";

function readStoredUnsavedWork(clientId) {
  if (!clientId || typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(`${UNSAVED_WORK_KEY}:${clientId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoredUnsavedWork(clientId, value) {
  if (!clientId || typeof window === "undefined") return;
  try {
    const key = `${UNSAVED_WORK_KEY}:${clientId}`;
    if (!value || !Object.keys(value).length) {
      window.sessionStorage.removeItem(key);
      return;
    }
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // session persistence is optional
  }
}

function selectedShiftStorageKey(uid, clientId) {
  return `${SELECTED_SHIFT_KEY}:${uid}:${clientId}`;
}

function readSelectedShiftId(uid, clientId) {
  if (!uid || !clientId || typeof window === "undefined") return "";
  try {
    return String(
      window.sessionStorage.getItem(selectedShiftStorageKey(uid, clientId)) || ""
    ).trim();
  } catch {
    return "";
  }
}

function writeSelectedShiftId(uid, clientId, shiftId) {
  if (!uid || !clientId || typeof window === "undefined") return;
  try {
    const key = selectedShiftStorageKey(uid, clientId);
    const clean = String(shiftId || "").trim();
    if (!clean) {
      window.sessionStorage.removeItem(key);
      return;
    }
    window.sessionStorage.setItem(key, clean);
  } catch {
    // session persistence is optional
  }
}

function shiftDateLockId(clientId, businessDate) {
  return `${clientId}_${businessDate}`;
}

function isOpenShiftForClient(snap, clientId) {
  return (
    snap?.exists() &&
    snap.data()?.status === "OPEN" &&
    snap.data()?.clientId === clientId
  );
}

/** Shop-admin binding on an OPEN ops shift (supports legacy openedByRole). */
function shopAdminOpsBinding(shiftData) {
  if (!shiftData || shiftData.status !== "OPEN") return null;
  const boundUid = String(
    shiftData.operationsBoundBy || shiftData.openedBy || ""
  ).trim();
  const boundRole = String(
    shiftData.operationsBoundByRole || shiftData.openedByRole || ""
  ).trim();
  if (!boundUid || boundRole !== "shop_admin") return null;
  return {
    uid: boundUid,
    role: boundRole,
    name: String(
      shiftData.operationsBoundByName ||
        shiftData.openedByName ||
        ""
    ).trim(),
    email: String(
      shiftData.operationsBoundByEmail ||
        shiftData.openedByEmail ||
        ""
    ).trim(),
    businessDate: String(shiftData.businessDate || "").trim(),
  };
}

function contactLabelFromBinding(binding) {
  if (!binding) return "another shop admin";
  const name = binding.name || "Shop admin";
  const email = binding.email;
  return email ? `${name} (${email})` : name;
}

export function ShiftProvider({ children }) {
  const {
    user,
    role,
    isStaff,
    isShopAdmin,
    isAdmin,
    isSuperAdmin,
    canManageShopOps,
    displayName,
  } = useAuth();
  const { activeClientId } = useClient();
  const [activeShift, setActiveShift] = useState(null);
  const [operationsShiftId, setOperationsShiftId] = useState("");
  const [operationsShift, setOperationsShift] = useState(null);
  const [sessionShiftId, setSessionShiftId] = useState("");
  const [settingsLoadedForClient, setSettingsLoadedForClient] = useState("");
  const [shiftDocLoadedFor, setShiftDocLoadedFor] = useState("");
  const [opsShiftDocLoadedFor, setOpsShiftDocLoadedFor] = useState("");
  const [shiftErrorState, setShiftErrorState] = useState(null);
  const [unsavedWork, setUnsavedWorkState] = useState(() =>
    readStoredUnsavedWork(activeClientId)
  );

  const followsOperationsShiftOnly = isStaff;
  const usesSessionShift = canManageShopOps;
  const openerContact = useMemo(
    () => ({
      name: String(displayName || "").trim(),
      email: String(user?.email || "").trim().toLowerCase(),
    }),
    [displayName, user?.email]
  );

  useEffect(() => {
    setUnsavedWorkState(readStoredUnsavedWork(activeClientId));
  }, [activeClientId]);

  useEffect(() => {
    if (!user?.uid || !activeClientId || !usesSessionShift) {
      setSessionShiftId("");
      return;
    }
    setSessionShiftId(readSelectedShiftId(user.uid, activeClientId));
  }, [user?.uid, activeClientId, usesSessionShift]);

  const setUnsavedWork = useCallback(
    (moduleId, labelOrNull) => {
      if (!moduleId) return;
      setUnsavedWorkState((current) => {
        const nextLabel =
          labelOrNull && String(labelOrNull).trim()
            ? String(labelOrNull).trim()
            : null;
        let next = current;
        if (!nextLabel) {
          if (!(moduleId in current)) return current;
          next = { ...current };
          delete next[moduleId];
        } else if (current[moduleId] === nextLabel) {
          return current;
        } else {
          next = { ...current, [moduleId]: nextLabel };
        }
        writeStoredUnsavedWork(activeClientId, next);
        return next;
      });
    },
    [activeClientId]
  );

  const unsavedWorkLabels = useMemo(
    () => Object.values(unsavedWork).filter(Boolean),
    [unsavedWork]
  );

  const bindSessionShift = useCallback(
    (shiftId) => {
      if (!user?.uid || !activeClientId || !usesSessionShift) return;
      const clean = String(shiftId || "").trim();
      writeSelectedShiftId(user.uid, activeClientId, clean);
      setSessionShiftId(clean);
    },
    [user?.uid, activeClientId, usesSessionShift]
  );

  // Staff always follow client_settings.operationsShiftId (delivery app does too).
  // Admin / super_admin / shop_admin: also load settings for open/close side effects.
  useEffect(() => {
    if (!activeClientId) {
      setOperationsShiftId("");
      setOperationsShift(null);
      setSettingsLoadedForClient("");
      setOpsShiftDocLoadedFor("");
      return undefined;
    }
    const settingsRef = doc(db, "client_settings", activeClientId);
    return onSnapshot(
      settingsRef,
      (snap) => {
        const opsId = String(snap.data()?.operationsShiftId || "").trim();
        setOperationsShiftId(opsId);
        setSettingsLoadedForClient(activeClientId);
        setShiftErrorState(null);
      },
      (error) => {
        console.error("Operations shift settings listener failed:", error);
        setOperationsShiftId("");
        setSettingsLoadedForClient(activeClientId);
        setShiftErrorState({
          clientId: activeClientId,
          message: error?.message || "Failed to load shift settings.",
        });
      }
    );
  }, [activeClientId]);

  // Keep a dedicated listener on the operations shift (staff binding + shop-admin gate).
  useEffect(() => {
    if (!activeClientId) {
      setOperationsShift(null);
      setOpsShiftDocLoadedFor("");
      return undefined;
    }
    if (settingsLoadedForClient !== activeClientId) {
      return undefined;
    }
    const opsId = String(operationsShiftId || "").trim();
    if (!opsId) {
      setOperationsShift(null);
      setOpsShiftDocLoadedFor(activeClientId);
      return undefined;
    }
    return onSnapshot(
      doc(db, "shifts", opsId),
      (snap) => {
        if (
          snap.exists() &&
          snap.data()?.clientId === activeClientId &&
          snap.data()?.status === "OPEN"
        ) {
          setOperationsShift({ id: snap.id, ...snap.data() });
        } else {
          setOperationsShift(null);
        }
        setOpsShiftDocLoadedFor(activeClientId);
      },
      (error) => {
        console.error("Operations shift listener failed:", error);
        setOperationsShift(null);
        setOpsShiftDocLoadedFor(activeClientId);
      }
    );
  }, [activeClientId, operationsShiftId, settingsLoadedForClient]);

  const resolvedShiftId = useMemo(() => {
    if (!activeClientId) return "";
    if (followsOperationsShiftOnly) {
      return operationsShiftId;
    }
    if (isShopAdmin) {
      // Shop admin works the operations shift; session mirrors it after open/attach.
      return operationsShiftId || sessionShiftId;
    }
    // admin / super_admin: session-selected shift only — never rebinds staff/delivery.
    return sessionShiftId;
  }, [
    activeClientId,
    followsOperationsShiftOnly,
    isShopAdmin,
    operationsShiftId,
    sessionShiftId,
  ]);

  const shopAdminOpsBlock = useMemo(() => {
    if (!isShopAdmin || !activeClientId || !user?.uid) return null;
    if (
      settingsLoadedForClient !== activeClientId ||
      opsShiftDocLoadedFor !== activeClientId
    ) {
      return null;
    }
    const binding = shopAdminOpsBinding(operationsShift);
    if (!binding || binding.uid === user.uid) return null;
    return {
      ownerName: binding.name || "Shop admin",
      ownerEmail: binding.email || "",
      businessDate: binding.businessDate || "",
      shiftId: operationsShift?.id || "",
      message: `A shift is open for this shop by ${contactLabelFromBinding(
        binding
      )}. Ask them to close it before you can use this shop.`,
    };
  }, [
    isShopAdmin,
    activeClientId,
    user?.uid,
    settingsLoadedForClient,
    opsShiftDocLoadedFor,
    operationsShift,
  ]);

  useEffect(() => {
    if (!activeClientId) {
      setActiveShift(null);
      setShiftDocLoadedFor("");
      return undefined;
    }
    if (settingsLoadedForClient !== activeClientId) {
      return undefined;
    }

    const targetId = String(resolvedShiftId || "").trim();
    if (!targetId) {
      setActiveShift(null);
      setShiftDocLoadedFor(activeClientId);
      return undefined;
    }

    let initialSnapshotPending = true;
    console.time("Shift Operation: Active Listener");
    return onSnapshot(
      doc(db, "shifts", targetId),
      (snap) => {
        if (initialSnapshotPending) {
          console.timeEnd("Shift Operation: Active Listener");
          initialSnapshotPending = false;
        }
        if (
          snap.exists() &&
          snap.data()?.clientId === activeClientId &&
          snap.data()?.status === "OPEN"
        ) {
          setActiveShift({ id: snap.id, ...snap.data() });
        } else {
          setActiveShift(null);
          if (usesSessionShift && sessionShiftId === targetId) {
            writeSelectedShiftId(user?.uid, activeClientId, "");
            setSessionShiftId("");
          }
        }
        setShiftDocLoadedFor(activeClientId);
        setShiftErrorState(null);
      },
      (error) => {
        if (initialSnapshotPending) {
          console.timeEnd("Shift Operation: Active Listener");
          initialSnapshotPending = false;
        }
        console.error("Shift listener failed:", error);
        setActiveShift(null);
        setShiftDocLoadedFor(activeClientId);
        setShiftErrorState({
          clientId: activeClientId,
          message: error?.message || "Failed to load active shift.",
        });
      }
    );
  }, [
    activeClientId,
    resolvedShiftId,
    settingsLoadedForClient,
    usesSessionShift,
    sessionShiftId,
    user?.uid,
  ]);

  const currentActiveShift =
    activeShift?.clientId === activeClientId && activeShift?.status === "OPEN"
      ? activeShift
      : null;
  const loadingShift =
    Boolean(activeClientId) &&
    (settingsLoadedForClient !== activeClientId ||
      shiftDocLoadedFor !== activeClientId ||
      (isShopAdmin && opsShiftDocLoadedFor !== activeClientId));
  const shiftError =
    shiftErrorState?.clientId === activeClientId
      ? shiftErrorState.message
      : "";

  async function openShift({ openingFloat, businessDate = todayYYYYMMDD() }) {
    if (!activeClientId) throw new Error("Select an active shop first.");
    if (!user?.uid) throw new Error("You must be signed in.");
    if (!canManageShopOps) {
      throw new Error("You do not have permission to open a shift.");
    }
    if (num(openingFloat) < 0) throw new Error("Opening float cannot be negative.");

    const cleanDate = String(businessDate || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw new Error("Select a valid business date.");
    }

    const shiftRef = doc(collection(db, "shifts"));
    const settingsRef = doc(db, "client_settings", activeClientId);
    const lockRef = doc(
      db,
      "shift_date_locks",
      shiftDateLockId(activeClientId, cleanDate)
    );
    const openedAtMs = Date.now();
    let resolvedShiftIdResult = shiftRef.id;
    let attachedExisting = false;

    console.time("Shift Operation: Open");
    let transactionAttempts = 0;
    try {
      await runTransaction(db, async (tx) => {
        transactionAttempts += 1;
        const [settingsSnap, lockSnap] = await Promise.all([
          tx.get(settingsRef),
          tx.get(lockRef),
        ]);

        const opsId = String(settingsSnap.data()?.operationsShiftId || "").trim();
        const legacyId = String(settingsSnap.data()?.activeShiftId || "").trim();
        const opsShiftRef = opsId ? doc(db, "shifts", opsId) : null;
        const legacyShiftRef =
          legacyId && legacyId !== opsId ? doc(db, "shifts", legacyId) : null;
        const opsShiftSnap = opsShiftRef ? await tx.get(opsShiftRef) : null;
        const legacyShiftSnap = legacyShiftRef
          ? await tx.get(legacyShiftRef)
          : null;
        const opsOpen = isOpenShiftForClient(opsShiftSnap, activeClientId);
        const legacyOpen = isOpenShiftForClient(legacyShiftSnap, activeClientId);
        const opsBinding = opsOpen
          ? shopAdminOpsBinding(opsShiftSnap.data())
          : null;
        const opsOwnedByOtherShopAdmin =
          Boolean(opsBinding) && opsBinding.uid !== user.uid;
        const opsOwnedBySelfShopAdmin =
          isShopAdmin && Boolean(opsBinding) && opsBinding.uid === user.uid;

        if (isShopAdmin && opsOwnedByOtherShopAdmin) {
          throw new Error(
            `A shift is open for this shop by ${contactLabelFromBinding(
              opsBinding
            )}. Ask them to close it before you can open a shift.`
          );
        }

        let lockShiftSnap = null;
        const lockShiftId = String(lockSnap.data()?.shiftId || "").trim();
        if (lockSnap.exists() && lockShiftId) {
          lockShiftSnap = await tx.get(doc(db, "shifts", lockShiftId));
        }

        const lockPointsToOpen =
          lockSnap.exists() &&
          isOpenShiftForClient(lockShiftSnap, activeClientId) &&
          String(lockShiftSnap.data()?.businessDate || "").trim() === cleanDate;

        const legacyMatchesDate =
          legacyOpen &&
          String(legacyShiftSnap.data()?.businessDate || "").trim() === cleanDate;
        const opsMatchesDate =
          opsOpen &&
          String(opsShiftSnap.data()?.businessDate || "").trim() === cleanDate;

        // Shop admin stays on their bound ops date (cannot open another date).
        if (
          opsOwnedBySelfShopAdmin &&
          opsBinding.businessDate &&
          opsBinding.businessDate !== cleanDate &&
          !lockPointsToOpen &&
          !opsMatchesDate
        ) {
          throw new Error(
            `Your operations shift stays on ${opsBinding.businessDate}. Close it before opening another date.`
          );
        }

        const attachShiftId = lockPointsToOpen
          ? lockShiftId
          : opsMatchesDate
            ? opsId
            : legacyMatchesDate
              ? legacyId
              : "";

        const claimOpsAsShopAdmin = (targetShiftId) => {
          if (!isShopAdmin || !targetShiftId) return;
          const targetRef = doc(db, "shifts", targetShiftId);
          tx.set(
            targetRef,
            {
              operationsBoundBy: user.uid,
              operationsBoundByRole: "shop_admin",
              operationsBoundByName: openerContact.name || "",
              operationsBoundByEmail: openerContact.email || "",
              operationsBoundAtMs: openedAtMs,
              updatedBy: user.uid,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        };

        // Admin/super_admin may set ops only when none is open (bootstrap).
        // Shop admin always establishes/reclaims ops. Never promote a private
        // admin date-shift to ops while a shop-admin ops shift already exists.
        const shouldBindOperationsShift = (targetShiftId) => {
          if (!targetShiftId) return false;
          if (isShopAdmin) return true;
          if (!opsOpen) return true;
          return opsId === targetShiftId;
        };

        if (attachShiftId) {
          // Reuse existing OPEN shift for this shop/date — no duplicate.
          resolvedShiftIdResult = attachShiftId;
          attachedExisting = true;
          if (!lockPointsToOpen || lockShiftId !== attachShiftId) {
            if (lockSnap.exists() && lockShiftId !== attachShiftId) {
              tx.delete(lockRef);
            }
            tx.set(lockRef, {
              clientId: activeClientId,
              businessDate: cleanDate,
              shiftId: attachShiftId,
              createdBy: user.uid,
              createdAtMs: openedAtMs,
              createdAt: serverTimestamp(),
            });
          }
          claimOpsAsShopAdmin(attachShiftId);
          const settingsPatch = {
            clientId: activeClientId,
            updatedAt: serverTimestamp(),
          };
          if (shouldBindOperationsShift(attachShiftId)) {
            settingsPatch.operationsShiftId = attachShiftId;
          }
          tx.set(settingsRef, settingsPatch, { merge: true });
          return;
        }

        if (lockSnap.exists()) {
          // Stale lock (shift missing/closed) — replace atomically.
          tx.delete(lockRef);
        }

        // Shop admin may create a new ops date even if an admin private/bootstrap
        // shift is open on another date. Only self-owned shop-admin ops blocks.
        if (opsOwnedBySelfShopAdmin) {
          throw new Error(
            `Your operations shift stays on ${
              opsBinding.businessDate || "the current date"
            }. Close it before opening another date.`
          );
        }

        const newShiftPayload = {
          clientId: activeClientId,
          businessDate: cleanDate,
          businessDateAt: toBusinessDate(cleanDate),
          openedBy: user.uid,
          openedByRole: role || "",
          openedByName: openerContact.name || "",
          openedByEmail: openerContact.email || "",
          openedAt: serverTimestamp(),
          openedAtMs,
          openingFloat: num(openingFloat),
          closedBy: null,
          closedAt: null,
          closedAtMs: null,
          closingCashCounted: null,
          zReportId: null,
          status: "OPEN",
        };
        if (isShopAdmin) {
          newShiftPayload.operationsBoundBy = user.uid;
          newShiftPayload.operationsBoundByRole = "shop_admin";
          newShiftPayload.operationsBoundByName = openerContact.name || "";
          newShiftPayload.operationsBoundByEmail = openerContact.email || "";
          newShiftPayload.operationsBoundAtMs = openedAtMs;
        }

        tx.set(shiftRef, newShiftPayload);
        tx.set(lockRef, {
          clientId: activeClientId,
          businessDate: cleanDate,
          shiftId: shiftRef.id,
          createdBy: user.uid,
          createdAtMs: openedAtMs,
          createdAt: serverTimestamp(),
        });

        const settingsPatch = {
          clientId: activeClientId,
          updatedAt: serverTimestamp(),
        };
        if (shouldBindOperationsShift(shiftRef.id)) {
          settingsPatch.operationsShiftId = shiftRef.id;
        }
        tx.set(settingsRef, settingsPatch, { merge: true });
        resolvedShiftIdResult = shiftRef.id;
        attachedExisting = false;
      });

      bindSessionShift(resolvedShiftIdResult);
      return resolvedShiftIdResult;
    } finally {
      console.debug(
        "Shift Operation: Open transaction attempts",
        transactionAttempts,
        attachedExisting ? "(attached existing)" : "(created)"
      );
      console.timeEnd("Shift Operation: Open");
    }
  }

  async function saveZReport({ closingCashCounted, zReport }) {
    if (!activeClientId) throw new Error("Select an active shop first.");
    if (!user?.uid) throw new Error("You must be signed in.");
    if (!currentActiveShift?.id) throw new Error("No open shift exists.");

    const shiftRef = doc(db, "shifts", currentActiveShift.id);
    const zReportRef = doc(collection(db, "z_reports"));
    const cashEntries = Array.isArray(zReport?.cashEntries)
      ? zReport.cashEntries
      : [];
    const creditEntries = Array.isArray(zReport?.creditEntries)
      ? zReport.creditEntries
      : [];
    const bankEntries = Array.isArray(zReport?.bankEntries)
      ? zReport.bankEntries
      : Array.isArray(zReport?.cardEntries)
        ? zReport.cardEntries
        : [];
    const bankTotal =
      zReport?.bankTotal != null && zReport.bankTotal !== ""
        ? num(zReport.bankTotal)
        : num(zReport?.cardTotal) + num(zReport?.qrTotal);
    const creditTransactionRefs = creditEntries.map(() =>
      doc(collection(db, "transactions"))
    );
    const savedAtMs = Date.now();
    const businessDate = String(
      zReport?.businessDate || currentActiveShift.businessDate || ""
    ).trim();

    if (!businessDate) throw new Error("Business date is required.");
    // One Z-report per day — identity is the business date (no terminal UI).
    const reportNo = String(zReport?.reportNo || businessDate).trim() || businessDate;
    const terminalId = String(zReport?.terminalId || "DAY").trim() || "DAY";
    const amountFields = [
      ["opening float", zReport.openingFloat],
      ["closing cash counted", closingCashCounted],
      ["gross sales", zReport.grossSales],
      ["net sales", zReport.netSales],
      ["cash total", zReport.cashTotal],
      ["bank total", bankTotal],
      ["credit sales total", zReport.creditSalesTotal],
    ];
    for (const [label, value] of amountFields) {
      if (num(value) < 0) throw new Error(`${label} cannot be negative.`);
    }
    if (
      toCents(zReport.grossSales) !==
      toCents(zReport.netSales) + toCents(zReport.creditSalesTotal)
    ) {
      throw new Error(
        "Gross Sales must equal Net Sales plus Credit Sales Total."
      );
    }
    if (cashEntries.length > 100) {
      throw new Error("A shift cannot contain more than 100 cash entries.");
    }
    if (creditEntries.length > 100) {
      throw new Error("A shift cannot contain more than 100 credit entries.");
    }
    if (bankEntries.length > 100) {
      throw new Error("A shift cannot contain more than 100 bank entries.");
    }
    for (const entry of cashEntries) {
      // A cash entry may have no customer (e.g. the day's total cash sales).
      if (num(entry?.amount) <= 0) {
        throw new Error("Every cash entry amount must be greater than zero.");
      }
    }
    for (const entry of creditEntries) {
      if (!String(entry?.partyId || "").trim()) {
        throw new Error("Every credit entry requires a customer.");
      }
      if (num(entry?.amount) <= 0) {
        throw new Error("Every credit entry amount must be greater than zero.");
      }
    }
    for (const entry of bankEntries) {
      if (!String(entry?.bankAccountId || "").trim()) {
        throw new Error("Every bank entry requires a bank account.");
      }
      if (num(entry?.amount) <= 0) {
        throw new Error("Every bank entry amount must be greater than zero.");
      }
    }
    if (
      cashEntries.reduce((sum, entry) => sum + toCents(entry.amount), 0) !==
      toCents(zReport.cashTotal)
    ) {
      throw new Error(
        "The individual cash entries must equal the Cash Total."
      );
    }
    if (
      creditEntries.reduce((sum, entry) => sum + toCents(entry.amount), 0) !==
      toCents(zReport.creditSalesTotal)
    ) {
      throw new Error(
        "The individual credit entries must equal the Credit Sales Total."
      );
    }
    if (
      bankEntries.reduce((sum, entry) => sum + toCents(entry.amount), 0) !==
      toCents(bankTotal)
    ) {
      throw new Error(
        "The individual bank entries must equal the Bank Total."
      );
    }

    console.time("Shift Operation: Save Z-Report");
    let transactionAttempts = 0;
    try {
      await runTransaction(db, async (tx) => {
        transactionAttempts += 1;
        const uniquePartyIds = Array.from(
          new Set([
            ...cashEntries
              .map((entry) => String(entry.partyId || "").trim())
              .filter(Boolean),
            ...creditEntries.map((entry) => String(entry.partyId)),
          ])
        );
        const uniqueBankAccountIds = Array.from(
          new Set(bankEntries.map((entry) => String(entry.bankAccountId)))
        );
        const partyRefs = uniquePartyIds.map((partyId) =>
          doc(db, "parties", partyId)
        );
        const bankAccountRefs = uniqueBankAccountIds.map((accountId) =>
          doc(db, "bank_accounts", accountId)
        );
        const [shiftSnap, ...lookups] = await Promise.all([
          tx.get(shiftRef),
          ...partyRefs.map((partyRef) => tx.get(partyRef)),
          ...bankAccountRefs.map((bankRef) => tx.get(bankRef)),
        ]);
        const uniquePartySnapshots = lookups.slice(0, partyRefs.length);
        const bankAccountSnapshots = lookups.slice(partyRefs.length);
        const partySnapshotById = new Map(
          uniquePartySnapshots.map((snapshot) => [snapshot.id, snapshot])
        );
        const bankAccountSnapshotById = new Map(
          bankAccountSnapshots.map((snapshot) => [snapshot.id, snapshot])
        );

        if (!shiftSnap.exists() || shiftSnap.data()?.status !== "OPEN") {
          throw new Error("This shift is no longer open.");
        }
        if (shiftSnap.data()?.clientId !== activeClientId) {
          throw new Error("Shift belongs to another shop.");
        }

        const normalizedCashEntries = cashEntries.map((entry) => {
          if (!String(entry.partyId || "").trim()) {
            return {
              partyId: "",
              partyName: String(entry.partyName || "").trim() || "Cash sales",
              amount: num(entry.amount),
            };
          }
          const partySnapshot = partySnapshotById.get(String(entry.partyId));
          const party = partySnapshot.data();
          const partyType = String(party?.type || "").trim().toLowerCase();
          if (
            !partySnapshot.exists() ||
            party?.clientId !== activeClientId ||
            !["customer", "both"].includes(partyType)
          ) {
            throw new Error("A cash entry contains an invalid customer.");
          }
          return {
            partyId: partySnapshot.id,
            partyName: String(party.name || entry.partyName || "").trim(),
            amount: num(entry.amount),
          };
        });

        const normalizedCreditEntries = creditEntries.map((entry, index) => {
          const partySnapshot = partySnapshotById.get(String(entry.partyId));
          const party = partySnapshot.data();
          const partyType = String(party?.type || "").trim().toLowerCase();
          if (
            !partySnapshot.exists() ||
            party?.clientId !== activeClientId ||
            !["customer", "both"].includes(partyType)
          ) {
            throw new Error("A credit entry contains an invalid customer.");
          }
          return {
            partyId: partySnapshot.id,
            partyName: String(party.name || entry.partyName || "").trim(),
            partyType: party.type || "Customer",
            amount: num(entry.amount),
            transactionId: creditTransactionRefs[index].id,
          };
        });

        const normalizedBankEntries = bankEntries.map((entry) => {
          const accountSnapshot = bankAccountSnapshotById.get(
            String(entry.bankAccountId)
          );
          const account = accountSnapshot?.data();
          if (
            !accountSnapshot?.exists() ||
            account?.clientId !== activeClientId ||
            account?.isActive === false
          ) {
            throw new Error("A bank entry contains an invalid bank account.");
          }
          return {
            bankAccountId: accountSnapshot.id,
            bankAccountName: String(
              account.accountName || entry.bankAccountName || ""
            ).trim(),
            amount: num(entry.amount),
          };
        });

        tx.set(zReportRef, {
          clientId: activeClientId,
          shiftId: shiftRef.id,
          reportNo,
          terminalId,
          businessDate,
          businessDateAt: toBusinessDate(businessDate),
          grossSales: num(zReport.grossSales),
          netSales: num(zReport.netSales),
          cashTotal: num(zReport.cashTotal),
          bankTotal,
          // Legacy mirrors so older EOD/report readers stay correct.
          cardTotal: bankTotal,
          qrTotal: 0,
          creditSalesTotal: num(zReport.creditSalesTotal),
          cashIncludesExternal: zReport.cashIncludesExternal === true,
          bankIncludesExternal: zReport.bankIncludesExternal === true,
          openingFloat: num(zReport.openingFloat),
          closingCashCounted: num(closingCashCounted),
          shiftOpenedAtMs: num(shiftSnap.data()?.openedAtMs),
          shiftStatus: "OPEN",
          cashEntries: normalizedCashEntries,
          creditEntries: normalizedCreditEntries.map(
            ({ partyId, partyName, amount, transactionId }) => ({
              partyId,
              partyName,
              amount,
              transactionId,
            })
          ),
          bankEntries: normalizedBankEntries,
          cardEntries: normalizedBankEntries,
          source: "manual",
          createdBy: user.uid,
          createdAt: serverTimestamp(),
          createdAtMs: savedAtMs,
        });

        normalizedCreditEntries.forEach((entry, index) => {
          tx.set(creditTransactionRefs[index], {
            ...buildTransactionPayload({
              clientId: activeClientId,
              date: businessDate,
              type: "sales",
              category: "Credit Sale",
              mode: "CREDIT",
              partyType: entry.partyType,
              partyId: entry.partyId,
              partyName: entry.partyName,
              description: `Z-Report ${businessDate} credit sale`,
              amountBeforeTax: entry.amount,
              totalAmount: entry.amount,
              amountIn: entry.amount,
              amountOut: 0,
              status: "POSTED",
              source: "z_report_credit",
              refType: "z_report",
              refId: zReportRef.id,
              shiftId: shiftRef.id,
            }),
            createdBy: user.uid,
            createdAt: serverTimestamp(),
          });
        });

        // Keep shift OPEN; only refresh opening float from the latest Z entry.
        tx.update(shiftRef, {
          openingFloat: num(zReport.openingFloat),
          updatedBy: user.uid,
          updatedAt: serverTimestamp(),
        });
      });

      return { shiftId: shiftRef.id, zReportId: zReportRef.id };
    } finally {
      console.debug(
        "Shift Operation: Save Z-Report transaction attempts",
        transactionAttempts
      );
      console.timeEnd("Shift Operation: Save Z-Report");
    }
  }

  /** @deprecated Prefer saveZReport + closeShiftWithoutZReport. Kept for compatibility. */
  async function closeShiftWithZReport(args) {
    const result = await saveZReport(args);
    await closeShiftWithoutZReport();
    return result;
  }

  async function closeShiftWithoutZReport() {
    if (!activeClientId) throw new Error("Select an active shop first.");
    if (!user?.uid) throw new Error("You must be signed in.");
    if (!canManageShopOps) {
      throw new Error("You do not have permission to close a shift.");
    }
    if (!currentActiveShift?.id) throw new Error("No open shift exists.");

    const shiftRef = doc(db, "shifts", currentActiveShift.id);
    const settingsRef = doc(db, "client_settings", activeClientId);
    const businessDate = String(currentActiveShift.businessDate || "").trim();
    const lockRef = businessDate
      ? doc(db, "shift_date_locks", shiftDateLockId(activeClientId, businessDate))
      : null;
    const closedAtMs = Date.now();

    console.time("Shift Operation: Close Without Z-Report");
    let transactionAttempts = 0;
    try {
      await runTransaction(db, async (tx) => {
        transactionAttempts += 1;
        const shiftSnap = await tx.get(shiftRef);
        const settingsSnap = await tx.get(settingsRef);
        const lockSnap = lockRef ? await tx.get(lockRef) : null;

        if (
          !shiftSnap.exists() ||
          shiftSnap.data()?.clientId !== activeClientId ||
          shiftSnap.data()?.status !== "OPEN"
        ) {
          throw new Error("The selected shift is no longer open.");
        }

        tx.update(shiftRef, {
          closedBy: user.uid,
          closedAt: serverTimestamp(),
          closedAtMs,
          closingCashCounted: null,
          zReportId: null,
          status: "CLOSED",
          closedWithoutZReport: true,
          updatedBy: user.uid,
          updatedAt: serverTimestamp(),
        });

        if (
          lockSnap?.exists() &&
          String(lockSnap.data()?.shiftId || "").trim() === shiftRef.id
        ) {
          tx.delete(lockRef);
        }

        const settingsPatch = {
          clientId: activeClientId,
          lastClosedShiftId: shiftRef.id,
          updatedAt: serverTimestamp(),
        };
        const opsId = String(settingsSnap.data()?.operationsShiftId || "").trim();
        if (opsId === shiftRef.id) {
          settingsPatch.operationsShiftId = deleteField();
        }
        // Clear legacy pointer only when it pointed at this shift.
        const legacyId = String(settingsSnap.data()?.activeShiftId || "").trim();
        if (legacyId === shiftRef.id) {
          settingsPatch.activeShiftId = deleteField();
        }
        tx.set(settingsRef, settingsPatch, { merge: true });
      });

      if (sessionShiftId === shiftRef.id) {
        bindSessionShift("");
      }

      return { shiftId: shiftRef.id };
    } finally {
      console.debug(
        "Shift Operation: Close Without Z-Report transaction attempts",
        transactionAttempts
      );
      console.timeEnd("Shift Operation: Close Without Z-Report");
    }
  }

  async function updateClosedZReport({
    zReportId,
    closingCashCounted,
    zReport,
  }) {
    if (!activeClientId) throw new Error("Select an active shop first.");
    if (!user?.uid) throw new Error("You must be signed in.");
    if (!String(zReportId || "").trim()) {
      throw new Error("Z-report ID is required.");
    }

    const cashEntries = Array.isArray(zReport?.cashEntries)
      ? zReport.cashEntries
      : [];
    const creditEntries = Array.isArray(zReport?.creditEntries)
      ? zReport.creditEntries
      : [];
    const bankEntries = Array.isArray(zReport?.bankEntries)
      ? zReport.bankEntries
      : Array.isArray(zReport?.cardEntries)
        ? zReport.cardEntries
        : [];
    const bankTotal =
      zReport?.bankTotal != null && zReport.bankTotal !== ""
        ? num(zReport.bankTotal)
        : num(zReport?.cardTotal) + num(zReport?.qrTotal);
    const replacementTransactionRefs = creditEntries.map(() =>
      doc(collection(db, "transactions"))
    );
    const businessDate = String(zReport?.businessDate || "").trim();

    if (!businessDate) throw new Error("Business date is required.");
    const reportNo = String(zReport?.reportNo || businessDate).trim() || businessDate;
    const terminalId = String(zReport?.terminalId || "DAY").trim() || "DAY";
    const amountFields = [
      ["opening float", zReport.openingFloat],
      ["closing cash counted", closingCashCounted],
      ["gross sales", zReport.grossSales],
      ["net sales", zReport.netSales],
      ["cash total", zReport.cashTotal],
      ["bank total", bankTotal],
      ["credit sales total", zReport.creditSalesTotal],
    ];
    for (const [label, value] of amountFields) {
      if (num(value) < 0) throw new Error(`${label} cannot be negative.`);
    }
    if (
      toCents(zReport.grossSales) !==
      toCents(zReport.netSales) + toCents(zReport.creditSalesTotal)
    ) {
      throw new Error(
        "Gross Sales must equal Net Sales plus Credit Sales Total."
      );
    }
    if (cashEntries.length > 100) {
      throw new Error("A Z-report cannot contain more than 100 cash entries.");
    }
    if (creditEntries.length > 100) {
      throw new Error("A Z-report cannot contain more than 100 credit entries.");
    }
    if (bankEntries.length > 100) {
      throw new Error("A Z-report cannot contain more than 100 bank entries.");
    }
    for (const entry of cashEntries) {
      // A cash entry may have no customer (e.g. the day's total cash sales).
      if (num(entry?.amount) <= 0) {
        throw new Error("Every cash entry amount must be greater than zero.");
      }
    }
    for (const entry of creditEntries) {
      if (!String(entry?.partyId || "").trim()) {
        throw new Error("Every credit entry requires a customer.");
      }
      if (num(entry?.amount) <= 0) {
        throw new Error("Every credit entry amount must be greater than zero.");
      }
    }
    for (const entry of bankEntries) {
      if (!String(entry?.bankAccountId || "").trim()) {
        throw new Error("Every bank entry requires a bank account.");
      }
      if (num(entry?.amount) <= 0) {
        throw new Error("Every bank entry amount must be greater than zero.");
      }
    }
    if (
      cashEntries.reduce((sum, entry) => sum + toCents(entry.amount), 0) !==
      toCents(zReport.cashTotal)
    ) {
      throw new Error(
        "The individual cash entries must equal the Cash Total."
      );
    }
    if (
      creditEntries.reduce((sum, entry) => sum + toCents(entry.amount), 0) !==
      toCents(zReport.creditSalesTotal)
    ) {
      throw new Error(
        "The individual credit entries must equal the Credit Sales Total."
      );
    }
    if (
      bankEntries.reduce((sum, entry) => sum + toCents(entry.amount), 0) !==
      toCents(bankTotal)
    ) {
      throw new Error(
        "The individual bank entries must equal the Bank Total."
      );
    }

    const zReportRef = doc(db, "z_reports", zReportId);
    console.time("Shift Operation: Update Z-Report");
    let transactionAttempts = 0;
    try {
      await runTransaction(db, async (tx) => {
        transactionAttempts += 1;
        const zReportSnapshot = await tx.get(zReportRef);
        if (!zReportSnapshot.exists()) {
          throw new Error("Z-report no longer exists.");
        }

        const existingZReport = zReportSnapshot.data();
        if (existingZReport.clientId !== activeClientId) {
          throw new Error("Z-report belongs to another shop.");
        }
        const shiftRef = doc(db, "shifts", existingZReport.shiftId);
        const oldTransactionRefs = (
          Array.isArray(existingZReport.creditEntries)
            ? existingZReport.creditEntries
            : []
        )
          .map((entry) => String(entry?.transactionId || "").trim())
          .filter(Boolean)
          .map((transactionId) => doc(db, "transactions", transactionId));
        const uniquePartyIds = Array.from(
          new Set([
            ...cashEntries
              .map((entry) => String(entry.partyId || "").trim())
              .filter(Boolean),
            ...creditEntries.map((entry) => String(entry.partyId)),
          ])
        );
        const uniqueBankAccountIds = Array.from(
          new Set(bankEntries.map((entry) => String(entry.bankAccountId)))
        );
        const partyRefs = uniquePartyIds.map((partyId) =>
          doc(db, "parties", partyId)
        );
        const bankAccountRefs = uniqueBankAccountIds.map((accountId) =>
          doc(db, "bank_accounts", accountId)
        );

        const allSnapshots = await Promise.all([
          tx.get(shiftRef),
          ...oldTransactionRefs.map((transactionRef) => tx.get(transactionRef)),
          ...partyRefs.map((partyRef) => tx.get(partyRef)),
          ...bankAccountRefs.map((bankRef) => tx.get(bankRef)),
        ]);
        const shiftSnapshot = allSnapshots[0];
        const oldTransactionSnapshots = allSnapshots.slice(
          1,
          1 + oldTransactionRefs.length
        );
        const partySnapshots = allSnapshots.slice(
          1 + oldTransactionRefs.length,
          1 + oldTransactionRefs.length + partyRefs.length
        );
        const bankAccountSnapshots = allSnapshots.slice(
          1 + oldTransactionRefs.length + partyRefs.length
        );
        const partySnapshotById = new Map(
          partySnapshots.map((snapshot) => [snapshot.id, snapshot])
        );
        const bankAccountSnapshotById = new Map(
          bankAccountSnapshots.map((snapshot) => [snapshot.id, snapshot])
        );

        const shiftData = shiftSnapshot.data() || {};
        const shiftStatus = String(shiftData.status || "").trim().toUpperCase();
        // Z-reports and shift close are separate: shifts are often closed with
        // zReportId left null (or never set). Allow edit when the Z-report's
        // shiftId points at this shift, and any stored zReportId matches.
        const shiftZReportId = String(shiftData.zReportId || "").trim();
        const shiftLinkedOk =
          !shiftZReportId || shiftZReportId === String(zReportId || "").trim();

        if (
          !shiftSnapshot.exists() ||
          shiftData.clientId !== activeClientId ||
          !["CLOSED", "OPEN"].includes(shiftStatus) ||
          !shiftLinkedOk
        ) {
          throw new Error(
            shiftZReportId && !shiftLinkedOk
              ? "This Z-report is not linked to the selected shift."
              : "The linked shift could not be validated for editing."
          );
        }
        if (
          shiftData.businessDate &&
          businessDate !== shiftData.businessDate
        ) {
          throw new Error("Z-report date must match the linked shift date.");
        }

      oldTransactionSnapshots.forEach((snapshot) => {
        if (!snapshot.exists()) return;
        const existingTransaction = snapshot.data();
        if (
          existingTransaction.clientId !== activeClientId ||
          existingTransaction.refType !== "z_report" ||
          existingTransaction.refId !== zReportId ||
          existingTransaction.source !== "z_report_credit"
        ) {
          throw new Error("A linked credit transaction failed validation.");
        }
      });

      const normalizedCashEntries = cashEntries.map((entry) => {
        if (!String(entry.partyId || "").trim()) {
          return {
            partyId: "",
            partyName: String(entry.partyName || "").trim() || "Cash sales",
            amount: num(entry.amount),
          };
        }
        const partySnapshot = partySnapshotById.get(String(entry.partyId));
        const party = partySnapshot.data();
        const partyType = String(party?.type || "").trim().toLowerCase();
        if (
          !partySnapshot.exists() ||
          party?.clientId !== activeClientId ||
          !["customer", "both"].includes(partyType)
        ) {
          throw new Error("A cash entry contains an invalid customer.");
        }
        return {
          partyId: partySnapshot.id,
          partyName: String(party.name || entry.partyName || "").trim(),
          amount: num(entry.amount),
        };
      });

      const normalizedCreditEntries = creditEntries.map((entry, index) => {
        const partySnapshot = partySnapshotById.get(String(entry.partyId));
        const party = partySnapshot.data();
        const partyType = String(party?.type || "").trim().toLowerCase();
        if (
          !partySnapshot.exists() ||
          party?.clientId !== activeClientId ||
          !["customer", "both"].includes(partyType)
        ) {
          throw new Error("A credit entry contains an invalid customer.");
        }
        return {
          partyId: partySnapshot.id,
          partyName: String(party.name || entry.partyName || "").trim(),
          partyType: party.type || "Customer",
          amount: num(entry.amount),
          transactionId: replacementTransactionRefs[index].id,
        };
      });

      const normalizedBankEntries = bankEntries.map((entry) => {
        const accountSnapshot = bankAccountSnapshotById.get(
          String(entry.bankAccountId)
        );
        const account = accountSnapshot?.data();
        if (
          !accountSnapshot?.exists() ||
          account?.clientId !== activeClientId ||
          account?.isActive === false
        ) {
          throw new Error("A bank entry contains an invalid bank account.");
        }
        return {
          bankAccountId: accountSnapshot.id,
          bankAccountName: String(
            account.accountName || entry.bankAccountName || ""
          ).trim(),
          amount: num(entry.amount),
        };
      });

      oldTransactionRefs.forEach((transactionRef) => tx.delete(transactionRef));
      normalizedCreditEntries.forEach((entry, index) => {
        tx.set(replacementTransactionRefs[index], {
          ...buildTransactionPayload({
            clientId: activeClientId,
            date: businessDate,
            type: "sales",
            category: "Credit Sale",
            mode: "CREDIT",
            partyType: entry.partyType,
            partyId: entry.partyId,
            partyName: entry.partyName,
            description: `Z-Report ${businessDate} credit sale`,
            amountBeforeTax: entry.amount,
            totalAmount: entry.amount,
            amountIn: entry.amount,
            amountOut: 0,
            status: "POSTED",
            source: "z_report_credit",
            refType: "z_report",
            refId: zReportId,
            shiftId: existingZReport.shiftId,
          }),
          createdBy: user.uid,
          createdAt: serverTimestamp(),
        });
      });

      tx.update(zReportRef, {
        reportNo,
        terminalId,
        businessDate,
        businessDateAt: toBusinessDate(businessDate),
        grossSales: num(zReport.grossSales),
        netSales: num(zReport.netSales),
        cashTotal: num(zReport.cashTotal),
        bankTotal,
        cardTotal: bankTotal,
        qrTotal: 0,
        creditSalesTotal: num(zReport.creditSalesTotal),
        cashIncludesExternal: zReport.cashIncludesExternal === true,
        bankIncludesExternal: zReport.bankIncludesExternal === true,
        openingFloat: num(zReport.openingFloat),
        closingCashCounted: num(closingCashCounted),
        shiftOpenedAtMs: num(shiftSnapshot.data()?.openedAtMs),
        shiftStatus: String(shiftSnapshot.data()?.status || "CLOSED")
          .trim()
          .toUpperCase() || "CLOSED",
        voidTotal: deleteField(),
        cashEntries: normalizedCashEntries,
        creditEntries: normalizedCreditEntries.map(
          ({ partyId, partyName, amount, transactionId }) => ({
            partyId,
            partyName,
            amount,
            transactionId,
          })
        ),
        bankEntries: normalizedBankEntries,
        cardEntries: normalizedBankEntries,
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
        updatedAtMs: Date.now(),
      });
      tx.update(shiftRef, {
        openingFloat: num(zReport.openingFloat),
        closingCashCounted: num(closingCashCounted),
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
      });
    } finally {
      console.debug(
        "Shift Operation: Update Z-Report transaction attempts",
        transactionAttempts
      );
      console.timeEnd("Shift Operation: Update Z-Report");
    }
  }

  async function updateActiveShiftBusinessDate(nextBusinessDate) {
    if (!activeClientId) throw new Error("Select an active shop first.");
    if (!user?.uid) throw new Error("You must be signed in.");
    if (!canManageShopOps) {
      throw new Error("You do not have permission to change the shift date.");
    }
    if (!currentActiveShift?.id) throw new Error("No open shift exists.");

    const cleanDate = String(nextBusinessDate || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw new Error("Select a valid business date.");
    }
    if (cleanDate === currentActiveShift.businessDate) {
      return currentActiveShift.id;
    }
    if (isShopAdmin) {
      throw new Error(
        "Shop admin operations shift stays on its opened date. Close the shift to work on another date."
      );
    }
    if (!isAdmin && !isSuperAdmin) {
      throw new Error("You do not have permission to change the shift date.");
    }
    if (unsavedWorkLabels.length) {
      throw new Error(
        `Save or clear unsaved work before changing the shift date: ${unsavedWorkLabels.join(
          ", "
        )}.`
      );
    }

    const isOnOperationsShift =
      Boolean(operationsShiftId) &&
      currentActiveShift.id === operationsShiftId;

    // Leaving the operations shift (or any shared date): bind a private session
    // shift for the target date without mutating the ops shift document.
    if (isOnOperationsShift) {
      return openShift({
        openingFloat: num(currentActiveShift.openingFloat),
        businessDate: cleanDate,
      });
    }

    const shiftRef = doc(db, "shifts", currentActiveShift.id);
    const oldDate = String(currentActiveShift.businessDate || "").trim();
    const oldLockRef = oldDate
      ? doc(db, "shift_date_locks", shiftDateLockId(activeClientId, oldDate))
      : null;
    const newLockRef = doc(
      db,
      "shift_date_locks",
      shiftDateLockId(activeClientId, cleanDate)
    );

    console.time("Shift Operation: Update Business Date");
    try {
      // If target date already has an OPEN shift, attach session to it instead
      // of moving this private shift (avoids duplicate OPEN per shop/date).
      let attachedId = "";
      await runTransaction(db, async (tx) => {
        const shiftSnap = await tx.get(shiftRef);
        const newLockSnap = await tx.get(newLockRef);
        const oldLockSnap = oldLockRef ? await tx.get(oldLockRef) : null;
        const settingsSnap = await tx.get(
          doc(db, "client_settings", activeClientId)
        );
        const opsId = String(
          settingsSnap.data()?.operationsShiftId || ""
        ).trim();

        if (
          !shiftSnap.exists() ||
          shiftSnap.data()?.clientId !== activeClientId ||
          shiftSnap.data()?.status !== "OPEN"
        ) {
          throw new Error("The active shift is no longer open.");
        }

        // Never move the operations shift date via this path.
        if (opsId && opsId === shiftRef.id) {
          throw new Error(
            "Cannot change the operations shift date. Switch your session date instead."
          );
        }

        if (newLockSnap.exists()) {
          const otherShiftId = String(newLockSnap.data()?.shiftId || "").trim();
          if (otherShiftId && otherShiftId !== shiftRef.id) {
            const otherSnap = await tx.get(doc(db, "shifts", otherShiftId));
            if (isOpenShiftForClient(otherSnap, activeClientId)) {
              attachedId = otherShiftId;
              return;
            }
          }
          tx.delete(newLockRef);
        }

        tx.update(shiftRef, {
          businessDate: cleanDate,
          businessDateAt: toBusinessDate(cleanDate),
          updatedBy: user.uid,
          updatedAt: serverTimestamp(),
        });

        if (
          oldLockSnap?.exists() &&
          String(oldLockSnap.data()?.shiftId || "").trim() === shiftRef.id
        ) {
          tx.delete(oldLockRef);
        }

        tx.set(newLockRef, {
          clientId: activeClientId,
          businessDate: cleanDate,
          shiftId: shiftRef.id,
          createdBy: user.uid,
          createdAtMs: Date.now(),
          createdAt: serverTimestamp(),
        });
      });

      if (attachedId) {
        bindSessionShift(attachedId);
        return attachedId;
      }
      return shiftRef.id;
    } finally {
      console.timeEnd("Shift Operation: Update Business Date");
    }
  }

  const isOnOperationsShift = Boolean(
    currentActiveShift?.id &&
      operationsShiftId &&
      currentActiveShift.id === operationsShiftId
  );

  return (
    <ShiftContext.Provider
      value={{
        activeShift: currentActiveShift,
        operationsShiftId,
        operationsShift,
        isOnOperationsShift,
        shopAdminOpsBlock,
        loadingShift,
        shiftError,
        unsavedWork,
        unsavedWorkLabels,
        setUnsavedWork,
        openShift,
        saveZReport,
        closeShiftWithZReport,
        closeShiftWithoutZReport,
        updateClosedZReport,
        updateActiveShiftBusinessDate,
      }}
    >
      {children}
    </ShiftContext.Provider>
  );
}
