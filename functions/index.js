/* functions/index.js */
const admin = require("firebase-admin");
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { defineString } = require("firebase-functions/params");

admin.initializeApp();
const db = admin.firestore();

// TEST bridge shared key (defineString — avoids Secret Manager / Blaze requirement).
// Set in functions/.env as RESTAURANT_DELIVERY_BRIDGE_SECRET=...
const restaurantBridgeSecret = defineString("RESTAURANT_DELIVERY_BRIDGE_SECRET", {
  default: "",
});
const RESTAURANT_DELIVERY_ORDERS = "restaurant_delivery_orders";

/* ---------- Restaurant POS activation (per-shop keys) ----------
 * New, separate collections, only reachable through these functions
 * (firestore.rules already denies all client access to unknown collections).
 */
const crypto = require("crypto");
const RESTAURANT_POS_CODES = "restaurant_pos_activation_codes";
const RESTAURANT_POS_DEVICES = "restaurant_pos_devices";
// One small doc per shop; its version goes up when something waits for the POS.
const POS_INBOX = "pos_inbox";
const POS_PENDING_FLAGS = [
  "localClaimApplied",
  "localStatusApplied",
  "localPaymentApplied",
  "localReleaseApplied",
  "localUndoApplied",
];
// Per-instance memory: skip re-reading the same device / shift docs on every POS sync.
const POS_CACHE_MS = 5 * 60 * 1000;
const posDeviceCache = new Map(); // deviceId -> { keyHash, clientId, at }
const posShiftCache = new Map(); // clientId -> { status, date, shiftId, lastSyncAt, at }
const POS_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 chars, no 0/O/1/I
const POS_CODE_LENGTH = 10;

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function normalizePosCode(raw) {
  return String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function newPosActivationCode() {
  const bytes = crypto.randomBytes(POS_CODE_LENGTH);
  let code = "";
  for (let i = 0; i < POS_CODE_LENGTH; i += 1) code += POS_CODE_ALPHABET[bytes[i] & 31];
  return code;
}

function formatPosCode(code) {
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

/** Per-shop POS key check. Returns { clientId } or null. Never throws on bad input. */
async function verifyRestaurantPosDevice(deviceIdRaw, keyRaw) {
  const deviceId = String(deviceIdRaw || "").trim();
  const key = String(keyRaw || "").trim();
  if (!/^pos_[A-Za-z0-9_-]{8,40}$/.test(deviceId) || key.length < 32 || key.length > 128) {
    return null;
  }
  const keyHash = sha256Hex(key);
  const cached = posDeviceCache.get(deviceId);
  if (cached && cached.keyHash === keyHash && Date.now() - cached.at < POS_CACHE_MS) {
    // Checked within the last 5 minutes (a revoked POS stops within 5 minutes).
    return { clientId: cached.clientId };
  }
  const ref = db.collection(RESTAURANT_POS_DEVICES).doc(deviceId);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const device = snap.data() || {};
  if (device.revokedAt || !device.keyHash || !device.clientId) return null;
  const a = Buffer.from(keyHash, "hex");
  const b = Buffer.from(String(device.keyHash), "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const now = Date.now();
  if (!device.lastSeenAt || now - Number(device.lastSeenAt) > 5 * 60 * 1000) {
    await ref.set({ lastSeenAt: now }, { merge: true });
  }
  posDeviceCache.set(deviceId, { keyHash, clientId: String(device.clientId), at: now });
  return { clientId: String(device.clientId) };
}

/**
 * Verify caller is a valid super_admin from Firestore users/{uid}
 * (No need for custom claims to start.)
 */
async function assertSuperAdmin(context) {
  if (!context.auth) {
    throw new HttpsError("unauthenticated", "You must be logged in.");
  }

  const uid = context.auth.uid;
  const snap = await db.collection("users").doc(uid).get();

  if (!snap.exists) {
    throw new HttpsError("permission-denied", "User profile missing.");
  }

  const data = snap.data();
  if (data?.isActive === false) {
    throw new HttpsError("permission-denied", "Account disabled.");
  }

  if (data?.role !== "super_admin") {
    throw new HttpsError("permission-denied", "Only super_admin can do this.");
  }

  return { uid, profile: data };
}

/**
 * ✅ Create a new Auth user + Firestore users/{uid} profile
 * Replaces secondary-auth approach.
 */
exports.superCreateUser = onCall({ region: "asia-south1" }, async (request) => {
  const { email, password, role, assignedShops } = request.data || {};
  const { uid: creatorUid } = await assertSuperAdmin(request);

  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanPassword = String(password || "");
  const cleanRole = role === "partner" ? "partner" : "admin";
  const shops = Array.isArray(assignedShops) ? assignedShops : [];

  if (!cleanEmail) {
    throw new HttpsError("invalid-argument", "Email is required.");
  }
  if (!cleanPassword || cleanPassword.length < 6) {
    throw new HttpsError("invalid-argument", "Password must be at least 6 characters.");
  }
  if (shops.length === 0) {
    throw new HttpsError("invalid-argument", "assignedShops must have at least 1 shop.");
  }

  try {
    // Create Auth user
    const userRecord = await admin.auth().createUser({
      email: cleanEmail,
      password: cleanPassword,
      emailVerified: false,
      disabled: false,
    });

    const newUid = userRecord.uid;

    // Create Firestore profile
    await db.collection("users").doc(newUid).set({
      uid: newUid,
      email: cleanEmail,
      role: cleanRole,              // "admin" | "partner"
      assignedShops: shops,         // array of clientIds
      createdBy: creatorUid,
      createdAt: Date.now(),
      isActive: true,
    });

    return { ok: true, uid: newUid };
  } catch (e) {
    // Friendly errors
    const msg = e?.message || "Failed to create user";
    if (msg.includes("email-already-exists")) {
      throw new HttpsError("already-exists", "Email already exists.");
    }
    throw new HttpsError("internal", msg);
  }
});

/**
 * ✅ Reset password securely (Admin SDK)
 * Super admin supplies target uid and a new temp password.
 */
exports.superResetUserPassword = onCall({ region: "asia-south1" }, async (request) => {
  const { targetUid, newPassword } = request.data || {};
  await assertSuperAdmin(request);

  const uid = String(targetUid || "").trim();
  const pwd = String(newPassword || "");

  if (!uid) {
    throw new HttpsError("invalid-argument", "targetUid is required.");
  }
  if (!pwd || pwd.length < 6) {
    throw new HttpsError("invalid-argument", "New password must be at least 6 characters.");
  }

  try {
    await admin.auth().updateUser(uid, { password: pwd });
    return { ok: true };
  } catch (e) {
    throw new HttpsError("internal", e?.message || "Failed to reset password");
  }
});

/**
 * ✅ Disable/Enable user in BOTH places:
 * - Firestore users/{uid}.isActive
 * - Firebase Auth disabled flag
 */
/**
 * Assert caller is active super_admin OR admin assigned to clientId.
 */
async function assertShopAdmin(request, clientId) {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be logged in.");
  }
  const uid = request.auth.uid;
  const snap = await db.collection("users").doc(uid).get();
  if (!snap.exists) {
    throw new HttpsError("permission-denied", "User profile missing.");
  }
  const data = snap.data() || {};
  if (data.isActive === false) {
    throw new HttpsError("permission-denied", "Account disabled.");
  }
  const role = String(data.role || "");
  const shops = Array.isArray(data.assignedShops) ? data.assignedShops : [];
  const shop = String(clientId || "").trim();
  if (role === "super_admin") {
    return { uid, profile: data };
  }
  if (
    (role === "admin" || role === "shop_admin") &&
    shop &&
    shops.includes(shop)
  ) {
    return { uid, profile: data };
  }
  throw new HttpsError(
    "permission-denied",
    "Only shop admin or super admin can do this."
  );
}

/**
 * Update Delivery Entry login email and/or password for a delivery_boy user.
 * Shop admin (assigned) or super_admin.
 */
exports.updateDeliveryBoyLogin = onCall(
  { region: "asia-south1" },
  async (request) => {
    const {
      targetUid,
      deliveryBoyId,
      clientId,
      email,
      password,
    } = request.data || {};

    const uid = String(targetUid || "").trim();
    const boyId = String(deliveryBoyId || "").trim();
    const shopId = String(clientId || "").trim();
    const nextEmail = String(email || "").trim().toLowerCase();
    const nextPassword = String(password || "");

    if (!uid) {
      throw new HttpsError("invalid-argument", "targetUid is required.");
    }
    if (!boyId) {
      throw new HttpsError("invalid-argument", "deliveryBoyId is required.");
    }
    if (!shopId) {
      throw new HttpsError("invalid-argument", "clientId is required.");
    }
    if (!nextEmail && !nextPassword) {
      throw new HttpsError(
        "invalid-argument",
        "Provide a new email and/or password."
      );
    }
    if (nextPassword && nextPassword.length < 6) {
      throw new HttpsError(
        "invalid-argument",
        "Password must be at least 6 characters."
      );
    }

    const { uid: callerUid } = await assertShopAdmin(request, shopId);

    const userSnap = await db.collection("users").doc(uid).get();
    if (!userSnap.exists) {
      throw new HttpsError("not-found", "Login user profile not found.");
    }
    const userData = userSnap.data() || {};
    if (userData.role !== "delivery_boy") {
      throw new HttpsError(
        "failed-precondition",
        "Target user is not a delivery boy login."
      );
    }
    if (String(userData.deliveryBoyId || "") !== boyId) {
      throw new HttpsError(
        "failed-precondition",
        "Login is not linked to this delivery boy."
      );
    }
    const assigned = Array.isArray(userData.assignedShops)
      ? userData.assignedShops
      : [];
    if (!assigned.includes(shopId)) {
      throw new HttpsError(
        "failed-precondition",
        "Login is not assigned to this shop."
      );
    }

    const boySnap = await db.collection("delivery_boys").doc(boyId).get();
    if (!boySnap.exists) {
      throw new HttpsError("not-found", "Delivery boy not found.");
    }
    const boyData = boySnap.data() || {};
    if (String(boyData.clientId || "") !== shopId) {
      throw new HttpsError(
        "failed-precondition",
        "Delivery boy does not belong to this shop."
      );
    }
    if (String(boyData.linkedUserId || "") !== uid) {
      throw new HttpsError(
        "failed-precondition",
        "Delivery boy login link does not match."
      );
    }

    const authPatch = {};
    if (nextEmail) authPatch.email = nextEmail;
    if (nextPassword) authPatch.password = nextPassword;

    try {
      if (Object.keys(authPatch).length) {
        await admin.auth().updateUser(uid, authPatch);
      }

      const now = Date.now();
      const userPatch = {
        updatedAt: now,
        updatedBy: callerUid,
      };
      if (nextEmail) userPatch.email = nextEmail;
      await db.collection("users").doc(uid).update(userPatch);

      if (nextEmail) {
        await db.collection("delivery_boys").doc(boyId).update({
          linkedUserEmail: nextEmail,
          updatedAt: now,
          updatedAtMs: now,
          updatedBy: callerUid,
        });
      }

      return {
        ok: true,
        email: nextEmail || userData.email || "",
        passwordUpdated: Boolean(nextPassword),
      };
    } catch (e) {
      const msg = e?.message || "Failed to update login";
      if (msg.includes("email-already-exists")) {
        throw new HttpsError("already-exists", "Email already exists.");
      }
      if (msg.includes("invalid-email")) {
        throw new HttpsError("invalid-argument", "Email is invalid.");
      }
      throw new HttpsError("internal", msg);
    }
  }
);

exports.superSetUserActive = onCall({ region: "asia-south1" }, async (request) => {
  const { targetUid, isActive } = request.data || {};
  const { uid: callerUid } = await assertSuperAdmin(request);

  const uid = String(targetUid || "").trim();
  const next = Boolean(isActive);

  if (!uid) {
    throw new HttpsError("invalid-argument", "targetUid is required.");
  }
  if (uid === callerUid && next === false) {
    throw new HttpsError("failed-precondition", "You cannot disable your own account.");
  }

  try {
    // Firestore
    await db.collection("users").doc(uid).update({
      isActive: next,
      updatedAt: Date.now(),
      updatedBy: callerUid,
    });

    // Auth
    await admin.auth().updateUser(uid, { disabled: !next });

    return { ok: true };
  } catch (e) {
    throw new HttpsError("internal", e?.message || "Failed to update user status");
  }
});

async function assertDeliveryBoyCaller(request, clientId) {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be logged in.");
  }
  const uid = request.auth.uid;
  const snap = await db.collection("users").doc(uid).get();
  if (!snap.exists) {
    throw new HttpsError("permission-denied", "User profile missing.");
  }
  const profile = snap.data() || {};
  if (profile.isActive === false) {
    throw new HttpsError("permission-denied", "Account disabled.");
  }
  if (profile.role !== "delivery_boy") {
    throw new HttpsError("permission-denied", "Delivery boy login required.");
  }
  const boyId = String(profile.deliveryBoyId || "").trim();
  if (!boyId) {
    throw new HttpsError("failed-precondition", "Delivery boy profile not linked.");
  }
  const shops = Array.isArray(profile.assignedShops) ? profile.assignedShops : [];
  const shop = String(clientId || "").trim();
  if (!shop || (!shops.includes(shop) && String(profile.clientId || "") !== shop)) {
    throw new HttpsError("permission-denied", "Not assigned to this shop.");
  }
  const boySnap = await db.collection("delivery_boys").doc(boyId).get();
  const boy = boySnap.exists ? boySnap.data() || {} : {};
  return {
    uid,
    deliveryBoyId: boyId,
    deliveryBoyName: String(boy.name || profile.email || "Delivery"),
    profile,
  };
}

function restaurantOrderRef(clientId, localOrderId) {
  return db
    .collection(RESTAURANT_DELIVERY_ORDERS)
    .doc(`${String(clientId).trim()}_${String(localOrderId).trim()}`);
}

/** First-wins accept for cellular Delivery Boys. */
exports.acceptRestaurantDeliveryOrder = onCall(
  { region: "asia-south1" },
  async (request) => {
    const orderDocId = String(request.data?.orderDocId || "").trim();
    const expectedRevision = String(request.data?.expectedRevision || "").trim();
    if (!orderDocId) {
      throw new HttpsError("invalid-argument", "orderDocId is required.");
    }
    const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(orderDocId);
    const existing = await ref.get();
    if (!existing.exists) {
      throw new HttpsError("not-found", "Order not found.");
    }
    const actor = await assertDeliveryBoyCaller(
      request,
      existing.data()?.clientId
    );
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new HttpsError("not-found", "Order not found.");
      }
      const order = snap.data() || {};
      if (order.status === "CLAIMED" && order.claimedByDeliveryBoyId === actor.deliveryBoyId) {
        return { alreadyAccepted: true, orderId: order.localOrderId };
      }
      if (order.status !== "AVAILABLE") {
        throw new HttpsError("failed-precondition", "Order is no longer available.");
      }
      if (expectedRevision && String(order.claimRevision || "") !== expectedRevision) {
        throw new HttpsError("aborted", "Order changed. Refresh and try again.");
      }
      const now = Date.now();
      tx.update(ref, {
        status: "CLAIMED",
        claimedByDeliveryBoyId: actor.deliveryBoyId,
        claimedByName: actor.deliveryBoyName,
        claimedByUid: actor.uid,
        claimedAt: now,
        claimRevision: `${String(order.claimRevision || "0")}:claimed:${now}`,
        localClaimApplied: false,
        updatedAt: now,
        deliveryLifecycle: {
          status: "PENDING",
          version: Number(order.deliveryLifecycle?.version || 0),
        },
        // A release request belongs to the previous rider only.
        releaseRequest: null,
      });
      return { alreadyAccepted: false, orderId: order.localOrderId };
    });
    return { ok: true, ...result };
  }
);

exports.updateRestaurantDeliveryStatus = onCall(
  { region: "asia-south1" },
  async (request) => {
    const orderDocId = String(request.data?.orderDocId || "").trim();
    const action = String(request.data?.action || "").trim().toUpperCase();
    const expectedVersion = Number(request.data?.expectedVersion || 0);
    if (!orderDocId) {
      throw new HttpsError("invalid-argument", "orderDocId is required.");
    }
    if (!["DELIVERED", "REQUEST_CANCEL"].includes(action)) {
      throw new HttpsError("invalid-argument", "Unsupported action.");
    }
    const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(orderDocId);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new HttpsError("not-found", "Order not found.");
      const order = snap.data() || {};
      const actor = await assertDeliveryBoyCaller(request, order.clientId);
      if (order.status === "AVAILABLE") {
        throw new HttpsError(
          "failed-precondition",
          "ORDER_RELEASED_BY_SHOP: This order was released by the shop. It is back in New orders."
        );
      }
      if (order.claimedByDeliveryBoyId !== actor.deliveryBoyId) {
        throw new HttpsError("permission-denied", "Not your delivery.");
      }
      if (order.status !== "CLAIMED") {
        throw new HttpsError("failed-precondition", "Order is not in delivery.");
      }
      if (order.releaseRequest?.status === "PENDING") {
        throw new HttpsError("failed-precondition", "Your release request is waiting for the shop.");
      }
      if (order.releaseRequest?.status === "APPROVED") {
        throw new HttpsError(
          "failed-precondition",
          "ORDER_RELEASED_BY_SHOP: This order was released by the shop. It is back in New orders."
        );
      }
      const life = order.deliveryLifecycle || { status: "PENDING", version: 0 };
      if (Number(life.version || 0) !== expectedVersion) {
        throw new HttpsError("aborted", "Status changed. Refresh and retry.");
      }
      const now = Date.now();
      if (action === "DELIVERED") {
        tx.update(ref, {
          status: "DELIVERED",
          deliveryLifecycle: { status: "DELIVERED", version: expectedVersion + 1, at: now },
          updatedAt: now,
          localStatusApplied: false,
        });
      } else {
        tx.update(ref, {
          status: "CANCEL_REQUESTED",
          deliveryLifecycle: {
            status: "CANCEL_REQUESTED",
            version: expectedVersion + 1,
            at: now,
            reason: String(request.data?.reason || "").trim(),
          },
          updatedAt: now,
          localStatusApplied: false,
        });
      }
    });
    return { ok: true };
  }
);

/**
 * Rider asks to give back an accepted order (before delivery / payment).
 * The POS cashier allows or refuses through the bridge; on allow the order
 * becomes AVAILABLE again for every rider.
 */
exports.requestReleaseRestaurantDeliveryOrder = onCall(
  { region: "asia-south1" },
  async (request) => {
    const orderDocId = String(request.data?.orderDocId || "").trim();
    const reason = String(request.data?.reason || "").replace(/[\x00-\x1f]/g, " ").trim().slice(0, 200);
    if (!orderDocId) {
      throw new HttpsError("invalid-argument", "orderDocId is required.");
    }
    const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(orderDocId);
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new HttpsError("not-found", "Order not found.");
      const order = snap.data() || {};
      const actor = await assertDeliveryBoyCaller(request, order.clientId);
      if (order.claimedByDeliveryBoyId !== actor.deliveryBoyId) {
        throw new HttpsError("permission-denied", "Not your delivery.");
      }
      if (order.status !== "CLAIMED" || (order.deliveryLifecycle?.status || "PENDING") !== "PENDING") {
        throw new HttpsError("failed-precondition", "Only an accepted order that is not delivered can be released.");
      }
      // A payment mark no longer blocks it (the shop clears it when it allows);
      // cash already handed over to the shop does.
      if (Number(order.shopPayment?.riderCashCents || 0) > 0) {
        throw new HttpsError("failed-precondition", "Your cash for this bill was already handed over. Ask the shop.");
      }
      if (order.releaseRequest?.status === "PENDING") {
        return { alreadyRequested: true, requestId: order.releaseRequest.requestId };
      }
      const now = Date.now();
      const requestId = `${now}_${Math.random().toString(36).slice(2, 10)}`;
      tx.update(ref, {
        releaseRequest: {
          status: "PENDING",
          requestId,
          reason,
          deliveryBoyId: actor.deliveryBoyId,
          deliveryBoyName: actor.deliveryBoyName,
          requestedAt: now,
        },
        localReleaseApplied: false,
        updatedAt: now,
      });
      return { alreadyRequested: false, requestId };
    });
    return { ok: true, ...result };
  }
);

/**
 * Rider marked an order delivered by mistake: asks the shop to undo it.
 * The POS cashier allows or refuses through the bridge; on allow the POS
 * reopens the order (posCallbackId) so it is out for delivery again with him.
 */
exports.requestUndoDeliveredRestaurantDeliveryOrder = onCall(
  { region: "asia-south1" },
  async (request) => {
    const orderDocId = String(request.data?.orderDocId || "").trim();
    const reason = String(request.data?.reason || "").replace(/[\x00-\x1f]/g, " ").trim().slice(0, 200);
    if (!orderDocId) {
      throw new HttpsError("invalid-argument", "orderDocId is required.");
    }
    if (reason.length < 3) {
      throw new HttpsError("invalid-argument", "Give a reason for the shop.");
    }
    const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(orderDocId);
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new HttpsError("not-found", "Order not found.");
      const order = snap.data() || {};
      const actor = await assertDeliveryBoyCaller(request, order.clientId);
      if (order.claimedByDeliveryBoyId !== actor.deliveryBoyId) {
        throw new HttpsError("permission-denied", "Not your delivery.");
      }
      const delivered =
        String(order.status || "").toUpperCase() === "DELIVERED" ||
        String(order.deliveryLifecycle?.status || "").toUpperCase() === "DELIVERED";
      if (!delivered) {
        throw new HttpsError("failed-precondition", "Only a delivered order can be undone.");
      }
      if (Number(order.shopPayment?.riderCashCents || 0) > 0) {
        throw new HttpsError("failed-precondition", "Your cash for this bill was already handed over. Ask the shop.");
      }
      if (order.undoRequest?.status === "PENDING") {
        return { alreadyRequested: true, requestId: order.undoRequest.requestId };
      }
      const now = Date.now();
      const requestId = `${now}_${Math.random().toString(36).slice(2, 10)}`;
      tx.update(ref, {
        undoRequest: {
          status: "PENDING",
          requestId,
          reason,
          deliveryBoyId: actor.deliveryBoyId,
          deliveryBoyName: actor.deliveryBoyName,
          requestedAt: now,
        },
        localUndoApplied: false,
        updatedAt: now,
      });
      return { alreadyRequested: false, requestId };
    });
    return { ok: true, ...result };
  }
);

exports.reportRestaurantDeliveryPayment = onCall(
  { region: "asia-south1" },
  async (request) => {
    const orderDocId = String(request.data?.orderDocId || "").trim();
    const reportType = String(request.data?.reportType || "").trim().toUpperCase();
    const expectedVersion = Number(request.data?.expectedVersion || 0);
    const allowed = [
      "CASH_WITH_BOY",
      "SHOP_PAID_REPORTED",
      "CREDIT_REPORTED",
      "PARTIAL_SHOP",
    ];
    if (!orderDocId) {
      throw new HttpsError("invalid-argument", "orderDocId is required.");
    }
    if (!allowed.includes(reportType)) {
      throw new HttpsError("invalid-argument", "Unsupported payment mark.");
    }
    const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(orderDocId);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new HttpsError("not-found", "Order not found.");
      const order = snap.data() || {};
      const actor = await assertDeliveryBoyCaller(request, order.clientId);
      if (order.claimedByDeliveryBoyId !== actor.deliveryBoyId) {
        throw new HttpsError("permission-denied", "Not your delivery.");
      }
      if (!["CLAIMED", "DELIVERED"].includes(order.status)) {
        throw new HttpsError("failed-precondition", "Accept the order first.");
      }
      if (order.releaseRequest?.status === "PENDING") {
        throw new HttpsError("failed-precondition", "Your release request is waiting for the shop.");
      }
      const pay = order.paymentReport || { status: "UNMARKED", version: 0 };
      if (Number(pay.version || 0) !== expectedVersion) {
        throw new HttpsError("aborted", "Payment mark changed. Refresh and retry.");
      }
      const now = Date.now();
      const cashCents = Math.max(0, Math.round(Number(request.data?.cashCents) || 0));
      const shopPaidCents = Math.max(
        0,
        Math.round(Number(request.data?.shopPaidCents) || 0)
      );
      const creditCents = Math.max(
        0,
        Math.round(Number(request.data?.creditCents) || 0)
      );
      const multi = request.data?.multi === true;
      const paymentReport = {
        status: reportType,
        version: expectedVersion + 1,
        reportedAt: now,
        reportedByDeliveryBoyId: actor.deliveryBoyId,
        multi: Boolean(multi),
      };
      if (multi || reportType === "PARTIAL_SHOP") {
        paymentReport.cashCents = cashCents;
        paymentReport.shopPaidCents = shopPaidCents;
        paymentReport.creditCents = creditCents;
      }
      tx.update(ref, {
        paymentReport,
        updatedAt: now,
        localPaymentApplied: false,
      });
    });
    return { ok: true };
  }
);

/**
 * Local POS bridge: publish ready orders + pull unapplied claims/status/payment.
 * Auth: shared secret header X-GTCT-BRIDGE-SECRET (Functions secret).
 */
exports.restaurantDeliveryBridge = onRequest(
  { region: "asia-south1" },
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set(
      "Access-Control-Allow-Headers",
      "Content-Type, X-GTCT-BRIDGE-SECRET, X-GTCT-DEVICE-ID, X-GTCT-DEVICE-KEY"
    );
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ error: "POST only" });
      return;
    }
    // A POS activated with a code sends its own key; others use the shared key (unchanged).
    let boundClientId = "";
    if (req.get("X-GTCT-DEVICE-ID")) {
      const device = await verifyRestaurantPosDevice(
        req.get("X-GTCT-DEVICE-ID"),
        req.get("X-GTCT-DEVICE-KEY")
      );
      if (!device) {
        res.status(401).json({ error: "Unauthorized POS. Activate it again with a new code." });
        return;
      }
      boundClientId = device.clientId;
    } else {
      const expected = String(restaurantBridgeSecret.value() || "").trim();
      const provided = String(req.get("X-GTCT-BRIDGE-SECRET") || "").trim();
      if (!expected || provided !== expected) {
        res.status(401).json({ error: "Unauthorized bridge." });
        return;
      }
    }
    const body = req.body || {};
    const clientId = String(body.clientId || "").trim();
    if (!clientId) {
      res.status(400).json({ error: "clientId is required." });
      return;
    }
    if (boundClientId && clientId !== boundClientId) {
      res.status(403).json({ error: "This POS is activated for a different shop." });
      return;
    }
    // An activated POS may only acknowledge its own shop's orders.
    const ownAckId = (id) => !boundClientId || String(id).startsWith(`${clientId}_`);
    const now = Date.now();

    // Keep Delivery App business date in lockstep with this shop's open POS shift.
    // Also mirror onto the Analytics operations shift so riders following
    // operationsShiftId (including older app builds) see the same date.
    if (body.businessShift && typeof body.businessShift === "object") {
      const shiftStatus = String(body.businessShift.status || "").toUpperCase();
      const shiftDate = String(body.businessShift.businessDate || "").slice(0, 10);
      const shiftId = String(body.businessShift.shiftId || "").trim().slice(0, 80);
      const settingsRef = db.collection("client_settings").doc(clientId);
      // Same shift as a few minutes ago on this instance: skip re-reading the
      // settings and the operations shift (only the once-a-minute "last sync" write).
      const cachedShift = posShiftCache.get(clientId);
      const shiftCacheFresh =
        cachedShift &&
        now - cachedShift.at < POS_CACHE_MS &&
        cachedShift.status === shiftStatus &&
        (shiftStatus !== "OPEN" ||
          (cachedShift.date === shiftDate && cachedShift.shiftId === shiftId));
      if (
        shiftStatus === "OPEN" &&
        /^\d{4}-\d{2}-\d{2}$/.test(shiftDate) &&
        shiftCacheFresh
      ) {
        if (now - Number(cachedShift.lastSyncAt || 0) >= 60000) {
          await settingsRef.set({ restaurantPosLastSyncAt: now }, { merge: true });
          cachedShift.lastSyncAt = now;
        }
      } else if (
        shiftStatus === "OPEN" &&
        /^\d{4}-\d{2}-\d{2}$/.test(shiftDate)
      ) {
        const existing = await settingsRef.get();
        const prev = existing.exists ? existing.data() || {} : {};
        let lastSyncAt = Number(prev.restaurantPosLastSyncAt || 0);
        if (
          prev.restaurantPosBusinessDate !== shiftDate ||
          prev.restaurantPosShiftStatus !== "OPEN" ||
          prev.restaurantPosShiftId !== shiftId
        ) {
          await settingsRef.set(
            {
              restaurantPosBusinessDate: shiftDate,
              restaurantPosShiftStatus: "OPEN",
              restaurantPosShiftId: shiftId,
              restaurantPosShiftSyncedAt: now,
              restaurantPosLastSyncAt: now,
            },
            { merge: true }
          );
          lastSyncAt = now;
        } else if (now - lastSyncAt >= 60000) {
          // "Updated from shop" on the rider app (at most one write a minute).
          await settingsRef.set({ restaurantPosLastSyncAt: now }, { merge: true });
          lastSyncAt = now;
        }
        const opsId = String(prev.operationsShiftId || "").trim();
        if (opsId) {
          const opsRef = db.collection("shifts").doc(opsId);
          const opsSnap = await opsRef.get();
          const ops = opsSnap.exists ? opsSnap.data() || {} : null;
          if (
            ops &&
            ops.clientId === clientId &&
            String(ops.status || "").toUpperCase() === "OPEN" &&
            String(ops.businessDate || "").slice(0, 10) !== shiftDate
          ) {
            await opsRef.set(
              {
                businessDate: shiftDate,
                restaurantPosMirroredAt: now,
              },
              { merge: true }
            );
          }
        }
        posShiftCache.set(clientId, { status: "OPEN", date: shiftDate, shiftId, lastSyncAt, at: now });
      } else if (shiftStatus === "CLOSED" && !shiftCacheFresh) {
        const existing = await settingsRef.get();
        const prev = existing.exists ? existing.data() || {} : {};
        if (prev.restaurantPosShiftStatus !== "CLOSED") {
          await settingsRef.set(
            {
              restaurantPosShiftStatus: "CLOSED",
              restaurantPosShiftSyncedAt: now,
            },
            { merge: true }
          );
        }
        posShiftCache.set(clientId, { status: "CLOSED", at: now });
      }
    }

    // POS answers to rider release requests, and shop-initiated releases
    // (empty cloud doc id + localOrderId). Applied before publishing so an
    // allowed order is offered to all riders again in this same sync.
    const releaseDecided = [];
    for (const d of (Array.isArray(body.releaseDecisions) ? body.releaseDecisions : []).slice(0, 100)) {
      const requestId = String(d?.requestId || "");
      const decision = String(d?.decision || "").toUpperCase();
      const localOrderId = String(d?.localOrderId || "").trim();
      let id = String(d?.id || "");
      if (!requestId || !["APPROVED", "REJECTED"].includes(decision)) continue;
      // Shop-initiated release rows often have no cloud doc id yet.
      if (!id && localOrderId) {
        id = `${clientId}_${localOrderId}`;
      }
      if (!id || !id.startsWith(`${clientId}_`) || !ownAckId(id)) continue;
      const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(id);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const o = snap.data() || {};
        const rr = o.releaseRequest;
        const note = String(d.note || "").slice(0, 200);
        // Rider-requested release: must match the pending request id.
        if (rr && rr.status === "PENDING" && rr.requestId === requestId) {
          if (decision === "APPROVED" && o.status === "CLAIMED") {
            tx.update(ref, {
              status: "AVAILABLE",
              claimedByDeliveryBoyId: "",
              claimedByName: "",
              claimedByUid: "",
              claimedAt: null,
              claimRevision: `${String(o.claimRevision || "0")}:released:${now}`,
              paymentReport: { status: "UNMARKED", version: 0 },
              deliveryLifecycle: {
                status: "PENDING",
                version: Number(o.deliveryLifecycle?.version || 0),
              },
              localClaimApplied: true,
              localStatusApplied: true,
              localPaymentApplied: true,
              localReleaseApplied: true,
              releaseRequest: { ...rr, status: "APPROVED", note, decidedAt: now },
              lastReleasedByDeliveryBoyId: rr.deliveryBoyId || "",
              updatedAt: now,
            });
          } else {
            tx.update(ref, {
              releaseRequest: {
                ...rr,
                status: decision === "APPROVED" ? "CLOSED" : "REJECTED",
                note,
                decidedAt: now,
              },
              localReleaseApplied: true,
              updatedAt: now,
            });
          }
          return;
        }
        // Shop released with no pending rider request — clear CLAIMED → AVAILABLE.
        if (
          decision === "APPROVED" &&
          o.status === "CLAIMED" &&
          (o.deliveryLifecycle?.status || "PENDING") === "PENDING"
        ) {
          tx.update(ref, {
            status: "AVAILABLE",
            claimedByDeliveryBoyId: "",
            claimedByName: "",
            claimedByUid: "",
            claimedAt: null,
            claimRevision: `${String(o.claimRevision || "0")}:shop-released:${now}`,
            paymentReport: { status: "UNMARKED", version: 0 },
            deliveryLifecycle: {
              status: "PENDING",
              version: Number(o.deliveryLifecycle?.version || 0),
            },
            localClaimApplied: true,
            localStatusApplied: true,
            localPaymentApplied: true,
            localReleaseApplied: true,
            releaseRequest: {
              status: "APPROVED",
              requestId,
              reason: note || "Shop released rider",
              deliveryBoyId: o.claimedByDeliveryBoyId || "",
              deliveryBoyName: o.claimedByName || "",
              requestedAt: now,
              decidedAt: now,
              note: note || "Shop released rider",
            },
            lastReleasedByDeliveryBoyId: o.claimedByDeliveryBoyId || "",
            updatedAt: now,
          });
        }
      });
      releaseDecided.push(requestId);
    }

    // POS answers to rider "undo delivered" requests. On allow the POS also sends
    // a call-back id with the order, which reopens it for the same rider.
    const undoDecided = [];
    for (const d of (Array.isArray(body.undoDecisions) ? body.undoDecisions : []).slice(0, 100)) {
      const requestId = String(d?.requestId || "");
      const decision = String(d?.decision || "").toUpperCase();
      const localOrderId = String(d?.localOrderId || "").trim();
      let id = String(d?.id || "");
      if (!requestId || !["APPROVED", "REJECTED"].includes(decision)) continue;
      if (!id && localOrderId) id = `${clientId}_${localOrderId}`;
      if (!id || !id.startsWith(`${clientId}_`) || !ownAckId(id)) continue;
      const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(id);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const o = snap.data() || {};
        const ur = o.undoRequest;
        if (!ur || ur.requestId !== requestId || ur.status !== "PENDING") return;
        tx.update(ref, {
          undoRequest: { ...ur, status: decision, note: String(d.note || "").slice(0, 200), decidedAt: now },
          localUndoApplied: true,
          updatedAt: now,
        });
      });
      undoDecided.push(requestId);
    }

    // Stable compare so unchanged POS publishes do not rewrite Firestore every
    // few seconds (that was making the Delivery App blink on every bridge tick).
    const publishFingerprint = (row) => {
      try {
        return JSON.stringify({
          orderNumber: row.orderNumber || "",
          tokenNumber: row.tokenNumber ?? null,
          businessDate: row.businessDate || "",
          customerName: row.customerName || "",
          customerPhone: row.customerPhone || "",
          blockNumber: row.blockNumber || "",
          roadNumber: row.roadNumber || "",
          buildingNumber: row.buildingNumber || "",
          addressNote: row.addressNote || "",
          orderNote: row.orderNote || "",
          currencyCode: row.currencyCode || "",
          currencyDecimals: Number(row.currencyDecimals ?? 2),
          totalCents: Number(row.totalCents || 0),
          goodsCents: Number(row.goodsCents || 0),
          deliveryChargeCents: Number(row.deliveryChargeCents || 0),
          taxCents: Number(row.taxCents || 0),
          taxName: row.taxName || "",
          shopPayment: row.shopPayment || null,
          paymentStatus: row.paymentStatus || "",
          splitReview: row.splitReview || null,
          claimRevision: row.claimRevision || "",
          prepRevision: row.prepRevision || "",
          lines: row.lines || [],
          status: row.status || "",
          claimedByDeliveryBoyId: row.claimedByDeliveryBoyId || "",
          claimedByName: row.claimedByName || "",
          posDelivered: row.posDelivered === true,
          posCallbackId: row.posCallbackId || "",
          posVoided: row.posVoided === true,
          posOnHold: row.posOnHold === true,
          posMoney: row.posMoney || null,
          posRiderDay: row.posRiderDay || null,
          paymentReport: row.paymentReport || null,
          deliveryLifecycle: row.deliveryLifecycle || null,
        });
      } catch {
        return "";
      }
    };

    const published = [];
    for (const order of Array.isArray(body.publishOrders) ? body.publishOrders : []) {
      const localOrderId = String(order.localOrderId || "").trim();
      if (!localOrderId) continue;
      const ref = restaurantOrderRef(clientId, localOrderId);
      const existing = await ref.get();
      const prev = existing.exists ? existing.data() || {} : {};
      // Older POS builds send their local rider row id (cdb_<delivery boy id>).
      const posClaimRaw = String(order.claimedBy || "").trim();
      const posClaimBoyId = posClaimRaw.startsWith("cdb_") ? posClaimRaw.slice(4) : posClaimRaw;
      // POS stores app riders as cdb_<id> with only [A-Za-z0-9_-]; compare the same way.
      const riderKey = (v) => {
        const id = String(v || "").trim();
        return id.startsWith("local:") ? id : id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
      };
      const posHasClaim = Boolean(posClaimBoyId);
      const prevStatus = String(prev.status || "").toUpperCase();
      const lifeStatus = String(prev.deliveryLifecycle?.status || "PENDING").toUpperCase();
      // Taken back on the POS (back to pending): out of the rider pool and the rider's
      // list until the shop marks it Ready again (then the normal publish below
      // makes it AVAILABLE). Finished orders are never put on hold.
      if (order.posOnHold === true) {
        if (!existing.exists) continue;
        if (
          ["DELIVERED", "CANCELLED"].includes(prevStatus) ||
          ["DELIVERED", "CANCELLED"].includes(lifeStatus)
        ) {
          continue;
        }
        const hadRider = ["CLAIMED", "CANCEL_REQUESTED"].includes(prevStatus);
        const holdNext = {
          ...prev,
          posOnHold: true,
          status: "ON_HOLD",
          claimedByDeliveryBoyId: "",
          claimedByName: "",
          claimedByUid: "",
          claimedAt: null,
          paymentReport: hadRider ? { status: "UNMARKED", version: 0 } : prev.paymentReport || null,
          lastReleasedByDeliveryBoyId: hadRider
            ? prev.claimedByDeliveryBoyId || ""
            : prev.lastReleasedByDeliveryBoyId || "",
          releaseRequest:
            prev.releaseRequest?.status === "PENDING"
              ? { ...prev.releaseRequest, status: "APPROVED", note: "Shop took the order back", decidedAt: now }
              : prev.releaseRequest || null,
          localClaimApplied: true,
          localStatusApplied: true,
          localPaymentApplied: true,
          localReleaseApplied: true,
        };
        if (publishFingerprint(prev) !== publishFingerprint(holdNext)) {
          await ref.set({ ...holdNext, updatedAt: now }, { merge: true });
          published.push(localOrderId);
        }
        continue;
      }
      // Voided on the POS: out of the rider pool and lists (a delivered order cannot be voided).
      if (order.posVoided === true) {
        if (!existing.exists) continue;
        const voidNext = {
          ...prev,
          posVoided: true,
          posMoney: null,
          posRiderDay: order.posRiderDay || null,
          status: prevStatus === "DELIVERED" ? "DELIVERED" : "CANCELLED",
          localClaimApplied: true,
          localStatusApplied: true,
          localPaymentApplied: true,
        };
        if (publishFingerprint(prev) !== publishFingerprint(voidNext)) {
          await ref.set({ ...voidNext, updatedAt: now }, { merge: true });
          published.push(localOrderId);
        }
        continue;
      }
      // Admin "Call back" on the POS: a delivered order is reopened once per
      // call-back id (undo delivered → back with the rider; recall → back to the pool).
      const posCallbackId = String(order.posCallbackId || "").trim();
      const shopCallback =
        existing.exists &&
        Boolean(posCallbackId) &&
        posCallbackId !== String(prev.posCallbackId || "") &&
        prevStatus !== "CANCELLED" &&
        (prevStatus === "DELIVERED" || lifeStatus === "DELIVERED") &&
        order.posDelivered !== true;
      const terminalCloud =
        !shopCallback &&
        (["DELIVERED", "CANCELLED"].includes(prevStatus) ||
          ["DELIVERED", "CANCELLED"].includes(lifeStatus));
      // Shop released locally (ready, no claim) while cloud still CLAIMED → return to pool.
      const shopClearedClaim =
        existing.exists &&
        prevStatus === "CLAIMED" &&
        !posHasClaim &&
        !terminalCloud;
      let next;
      if (shopCallback && posHasClaim) {
        // Undo delivered: out for delivery again with the POS rider.
        const sameRider = riderKey(prev.claimedByDeliveryBoyId) === riderKey(posClaimBoyId);
        next = {
          ...order,
          clientId,
          localOrderId,
          status: "CLAIMED",
          claimedByDeliveryBoyId: posClaimBoyId,
          claimedByName: order.posRiderName || prev.claimedByName || "",
          claimedByUid: sameRider ? prev.claimedByUid || "" : "",
          claimedAt: sameRider ? prev.claimedAt || now : now,
          assignedByShop: Boolean(order.posAssignedByShop || prev.assignedByShop),
          paymentReport: sameRider ? prev.paymentReport || null : { status: "UNMARKED", version: 0 },
          shopPayment: order.shopPayment || prev.shopPayment || null,
          deliveryLifecycle: {
            status: "PENDING",
            version: Number(prev.deliveryLifecycle?.version || 0) + 1,
            at: now,
            by: "SHOP",
            calledBack: true,
          },
          calledBackByShop: { at: now, kind: String(order.posCallbackKind || "UNDO_DELIVERED") },
          posCallbackId,
          localClaimApplied: true,
          localStatusApplied: true,
          localPaymentApplied: prev.localPaymentApplied === true,
          publishedAt: prev.publishedAt || now,
        };
      } else if (shopCallback) {
        // Called back from the rider after delivery: back to the pool.
        next = {
          ...order,
          clientId,
          localOrderId,
          status: "AVAILABLE",
          claimedByDeliveryBoyId: "",
          claimedByName: "",
          claimedByUid: "",
          claimedAt: null,
          claimRevision: `${String(prev.claimRevision || order.claimRevision || "0")}:shop-callback:${now}`,
          paymentReport: { status: "UNMARKED", version: 0 },
          shopPayment: order.shopPayment || prev.shopPayment || null,
          deliveryLifecycle: {
            status: "PENDING",
            version: Number(prev.deliveryLifecycle?.version || 0) + 1,
          },
          calledBackByShop: { at: now, kind: String(order.posCallbackKind || "RECALL") },
          posCallbackId,
          lastReleasedByDeliveryBoyId: prev.claimedByDeliveryBoyId || "",
          localClaimApplied: true,
          localStatusApplied: true,
          localPaymentApplied: true,
          localReleaseApplied: true,
          publishedAt: prev.publishedAt || now,
        };
      } else if (shopClearedClaim) {
        next = {
          ...order,
          clientId,
          localOrderId,
          status: "AVAILABLE",
          claimedByDeliveryBoyId: "",
          claimedByName: "",
          claimedByUid: "",
          claimedAt: null,
          claimRevision: `${String(prev.claimRevision || order.claimRevision || "0")}:shop-released:${now}`,
          paymentReport: { status: "UNMARKED", version: 0 },
          shopPayment: order.shopPayment || prev.shopPayment || null,
          deliveryLifecycle: {
            status: "PENDING",
            version: Number(prev.deliveryLifecycle?.version || 0),
          },
          localClaimApplied: true,
          localStatusApplied: true,
          localPaymentApplied: true,
          localReleaseApplied: true,
          lastReleasedByDeliveryBoyId: prev.claimedByDeliveryBoyId || "",
          releaseRequest: prev.releaseRequest?.status === "PENDING"
            ? {
                ...prev.releaseRequest,
                status: "APPROVED",
                note: "Shop released rider",
                decidedAt: now,
              }
            : prev.releaseRequest || {
                status: "APPROVED",
                requestId: `shop-publish-${now}`,
                reason: "Shop released rider",
                deliveryBoyId: prev.claimedByDeliveryBoyId || "",
                deliveryBoyName: prev.claimedByName || "",
                requestedAt: now,
                decidedAt: now,
                note: "Shop released rider",
              },
          publishedAt: prev.publishedAt || now,
        };
      } else if (terminalCloud) {
        // Finished on cloud — refresh cashier fields only; never reopen the pool.
        next = {
          ...order,
          clientId,
          localOrderId,
          status: prevStatus === "CANCELLED" ? "CANCELLED" : "DELIVERED",
          claimedByDeliveryBoyId: prev.claimedByDeliveryBoyId || "",
          claimedByName: prev.claimedByName || "",
          claimedByUid: prev.claimedByUid || "",
          claimedAt: prev.claimedAt || null,
          paymentReport: prev.paymentReport || order.paymentReport || null,
          shopPayment: order.shopPayment || prev.shopPayment || null,
          deliveryLifecycle: prev.deliveryLifecycle || order.deliveryLifecycle || null,
          localClaimApplied: true,
          localStatusApplied: prev.localStatusApplied === true,
          localPaymentApplied: prev.localPaymentApplied === true,
          publishedAt: prev.publishedAt || now,
        };
      } else if (
        posHasClaim &&
        existing.exists &&
        riderKey(prev.claimedByDeliveryBoyId) === riderKey(posClaimBoyId) &&
        ["CLAIMED", "CANCEL_REQUESTED"].includes(prevStatus)
      ) {
        // Same rider on POS and cloud: keep the rider's own marks (payment report,
        // cancel request, release request) exactly as they are.
        const shopDelivered =
          order.posDelivered === true && prevStatus === "CLAIMED" && lifeStatus === "PENDING";
        next = {
          ...order,
          clientId,
          localOrderId,
          status: shopDelivered ? "DELIVERED" : prevStatus,
          claimedByDeliveryBoyId: prev.claimedByDeliveryBoyId || "",
          claimedByName: prev.claimedByName || order.posRiderName || "",
          claimedByUid: prev.claimedByUid || "",
          claimedAt: prev.claimedAt || null,
          paymentReport: prev.paymentReport || order.paymentReport || null,
          shopPayment: order.shopPayment || prev.shopPayment || null,
          deliveryLifecycle: shopDelivered
            ? {
                status: "DELIVERED",
                version: Number(prev.deliveryLifecycle?.version || 0) + 1,
                at: now,
                by: "SHOP",
              }
            : prev.deliveryLifecycle || order.deliveryLifecycle || null,
          localClaimApplied: true,
          localStatusApplied: shopDelivered ? true : prev.localStatusApplied === true,
          localPaymentApplied: prev.localPaymentApplied === true,
          publishedAt: prev.publishedAt || now,
        };
      } else if (posHasClaim) {
        // The shop gave this order to a rider on the POS (or changed the rider):
        // the POS wins, so it shows in that rider's app and leaves everyone else's.
        next = {
          ...order,
          clientId,
          localOrderId,
          status: order.posDelivered === true ? "DELIVERED" : "CLAIMED",
          claimedByDeliveryBoyId: posClaimBoyId,
          claimedByName: order.posRiderName || "",
          claimedByUid: "",
          claimedAt: now,
          claimRevision: `${String(prev.claimRevision || order.claimRevision || "0")}:shop-assigned:${now}`,
          assignedByShop: true,
          previousClaimedByDeliveryBoyId:
            prevStatus === "CLAIMED" || prevStatus === "CANCEL_REQUESTED"
              ? prev.claimedByDeliveryBoyId || ""
              : "",
          paymentReport: { status: "UNMARKED", version: 0 },
          shopPayment: order.shopPayment || prev.shopPayment || null,
          deliveryLifecycle: {
            status: order.posDelivered === true ? "DELIVERED" : "PENDING",
            version: Number(prev.deliveryLifecycle?.version || 0) + (order.posDelivered === true ? 1 : 0),
            ...(order.posDelivered === true ? { at: now, by: "SHOP" } : {}),
          },
          // A release request belongs to the previous rider only.
          releaseRequest: null,
          localClaimApplied: true,
          localStatusApplied: true,
          localPaymentApplied: true,
          localReleaseApplied: true,
          publishedAt: prev.publishedAt || now,
        };
      } else if (
        existing.exists &&
        ["CLAIMED", "CANCEL_REQUESTED"].includes(prevStatus)
      ) {
        // POS has no claim yet but cloud still shows an in-flight rider claim — keep it
        // until the rider finishes or the shop release path above clears it.
        next = {
          ...order,
          clientId,
          localOrderId,
          status: prevStatus,
          claimedByDeliveryBoyId: prev.claimedByDeliveryBoyId || "",
          claimedByName: prev.claimedByName || "",
          claimedByUid: prev.claimedByUid || "",
          claimedAt: prev.claimedAt || null,
          paymentReport: prev.paymentReport || order.paymentReport || null,
          shopPayment: order.shopPayment || prev.shopPayment || null,
          deliveryLifecycle: prev.deliveryLifecycle || order.deliveryLifecycle || null,
          localClaimApplied: prev.localClaimApplied === true,
          localStatusApplied: prev.localStatusApplied === true,
          localPaymentApplied: prev.localPaymentApplied === true,
          publishedAt: prev.publishedAt || now,
        };
      } else {
        next = {
          ...order,
          clientId,
          localOrderId,
          status: "AVAILABLE",
          claimedByDeliveryBoyId: "",
          claimedByName: "",
          claimedByUid: "",
          claimedAt: null,
          paymentReport: order.paymentReport || {
            status: "UNMARKED",
            version: 0,
          },
          deliveryLifecycle: order.deliveryLifecycle || {
            status: "PENDING",
            version: 0,
          },
          // Nothing for the POS to apply while it waits in the pool (a rider's
          // accept sets this to false); keeps it out of the per-sync pending query.
          localClaimApplied: true,
          localStatusApplied: true,
          localPaymentApplied: true,
          publishedAt: prev.publishedAt || now,
        };
      }
      if (existing.exists && publishFingerprint(prev) === publishFingerprint(next)) {
        continue;
      }
      await ref.set({ ...next, updatedAt: now }, { merge: true });
      published.push(localOrderId);
    }

    // Only the orders that have something waiting for the POS (one small query per
    // flag; equality filters only, so no composite index). The old single query read
    // 300 of the shop's orders every sync: costly, and orders outside those 300 never
    // reached the POS (e.g. a rider's "Delivered").
    const pendingQuery = (field) =>
      db
        .collection(RESTAURANT_DELIVERY_ORDERS)
        .where("clientId", "==", clientId)
        .where(field, "==", false)
        .limit(200)
        .get();
    // Inbox: a newer POS sends the inbox version it last saw with nothing waiting.
    // Unchanged version = nothing new for this shop, so the five searches are skipped
    // (1 read instead of 5+). Older POS builds don't send "inbox" and work as before.
    const wantsInbox = body.inbox === true;
    let inboxVersion = null;
    let inboxSkipped = false;
    if (wantsInbox) {
      const inboxSnap = await db.collection(POS_INBOX).doc(clientId).get();
      inboxVersion = inboxSnap.exists ? Number(inboxSnap.data()?.version || 0) : 0;
      inboxSkipped = Number.isInteger(body.inboxSeen) && body.inboxSeen === inboxVersion;
    }
    const pendingSnaps = inboxSkipped
      ? []
      : await Promise.all([
          pendingQuery("localClaimApplied"),
          pendingQuery("localStatusApplied"),
          pendingQuery("localPaymentApplied"),
          pendingQuery("localReleaseApplied"),
          pendingQuery("localUndoApplied"),
        ]);
    const clientOrderMap = new Map();
    for (const snap of pendingSnaps) {
      for (const docSnap of snap.docs) {
        if (!clientOrderMap.has(docSnap.id)) {
          clientOrderMap.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
        }
      }
    }
    const clientOrders = [...clientOrderMap.values()];
    // Pool orders published by older code carry localClaimApplied=false with nothing
    // to apply: mark them once so they stop being read on every sync.
    for (const row of clientOrders) {
      if (row.status === "AVAILABLE" && row.localClaimApplied === false && !row.claimedByDeliveryBoyId) {
        const healRef = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(row.id);
        // In a transaction: a rider accepting at this moment must keep its flag.
        await db.runTransaction(async (tx) => {
          const cur = await tx.get(healRef);
          const d = cur.exists ? cur.data() || {} : {};
          if (d.status === "AVAILABLE" && d.localClaimApplied === false && !d.claimedByDeliveryBoyId) {
            tx.update(healRef, { localClaimApplied: true });
          }
        });
      }
    }
    const pendingClaims = clientOrders.filter(
      (row) =>
        row.localClaimApplied === false &&
        row.status !== "AVAILABLE" &&
        row.claimedByDeliveryBoyId
    );
    const pendingStatuses = clientOrders.filter(
      (row) => row.localStatusApplied === false
    );
    const pendingPayments = clientOrders.filter(
      (row) => row.localPaymentApplied === false
    );
    const pendingReleases = clientOrders.filter(
      (row) => row.releaseRequest?.status === "PENDING" && row.localReleaseApplied === false
    );
    const pendingUndos = clientOrders.filter(
      (row) => row.undoRequest?.status === "PENDING" && row.localUndoApplied === false
    );

    for (const id of (Array.isArray(body.ackClaimIds) ? body.ackClaimIds : []).filter(ownAckId)) {
      const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(String(id));
      await ref.set({ localClaimApplied: true, updatedAt: now }, { merge: true });
    }
    for (const id of (Array.isArray(body.ackStatusIds) ? body.ackStatusIds : []).filter(ownAckId)) {
      const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(String(id));
      await ref.set({ localStatusApplied: true, updatedAt: now }, { merge: true });
    }
    for (const id of (Array.isArray(body.ackPaymentIds) ? body.ackPaymentIds : []).filter(ownAckId)) {
      const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(String(id));
      await ref.set({ localPaymentApplied: true, updatedAt: now }, { merge: true });
    }
    for (const id of (Array.isArray(body.ackReleaseIds) ? body.ackReleaseIds : []).filter(ownAckId)) {
      const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(String(id));
      await ref.set({ localReleaseApplied: true, updatedAt: now }, { merge: true });
    }
    for (const id of (Array.isArray(body.ackUndoIds) ? body.ackUndoIds : []).filter(ownAckId)) {
      const ref = db.collection(RESTAURANT_DELIVERY_ORDERS).doc(String(id));
      await ref.set({ localUndoApplied: true, updatedAt: now }, { merge: true });
    }

    // Commission settings of the delivery boys working this shop's orders (from
    // their GTCT Analytics profile) so the POS settles with the same percentage.
    // Riders of the pending orders, plus the shop's app riders the POS lists now and then.
    const posRiderIds = (Array.isArray(body.riderIds) ? body.riderIds : [])
      .map((v) => String(v || "").trim())
      .filter((v) => /^[A-Za-z0-9_-]{1,80}$/.test(v));
    const boyIds = [
      ...new Set([
        ...clientOrders.map((row) => String(row.claimedByDeliveryBoyId || "").trim()).filter(Boolean),
        ...posRiderIds,
      ]),
    ].slice(0, 100);
    let riders = [];
    if (boyIds.length) {
      const snaps = await db.getAll(...boyIds.map((id) => db.collection("delivery_boys").doc(id)));
      riders = snaps
        .filter((snap) => snap.exists)
        .map((snap) => {
          const boy = snap.data() || {};
          const nested = boy.deliveryCommission || {};
          const enabled =
            boy.commissionEnabled != null ? Boolean(boy.commissionEnabled) : Boolean(nested.enabled);
          const rawRate = boy.commissionRate != null ? boy.commissionRate : nested.rate;
          const rate = Math.max(0, Number(rawRate) || 0);
          const type = String(boy.commissionType || "").toUpperCase();
          const out = {
            deliveryBoyId: snap.id,
            commissionEnabled: enabled,
            commissionRate: Number.isFinite(rate) ? rate : 0,
          };
          // New commission types only (old docs keep the original reply shape).
          if (type === "BILL_TOTAL" || type === "DAILY_TARGET") out.commissionType = type;
          if (type === "DAILY_TARGET") {
            out.commissionTiers = (Array.isArray(boy.commissionTiers) ? boy.commissionTiers : [])
              .slice(0, 20)
              .map((t) => ({ fromAmount: Number(t?.fromAmount) || 0, amount: Number(t?.amount) || 0 }));
          }
          return out;
        });
    }

    // Lightweight pool snapshot so POS/ops can confirm what riders will see
    // without a separate Firestore console query.
    const shiftDay =
      body.businessShift && typeof body.businessShift === "object"
        ? String(body.businessShift.businessDate || "").slice(0, 10)
        : "";
    // Counts over the orders read above (only those waiting for the POS).
    const poolStats = {
      total: clientOrders.length,
      available: 0,
      availableToday: 0,
      claimed: 0,
      delivered: 0,
      other: 0,
      businessDate: shiftDay || null,
    };
    for (const row of clientOrders) {
      const st = String(row.status || "").toUpperCase();
      const day = String(row.businessDate || "").slice(0, 10);
      if (st === "AVAILABLE") {
        poolStats.available += 1;
        if (shiftDay && day === shiftDay) poolStats.availableToday += 1;
      } else if (st === "CLAIMED" || st === "CANCEL_REQUESTED") {
        poolStats.claimed += 1;
      } else if (st === "DELIVERED" || st === "CANCELLED") {
        poolStats.delivered += 1;
      } else {
        poolStats.other += 1;
      }
    }

    res.status(200).json({
      ok: true,
      publishedCount: published.length,
      pendingClaims,
      pendingStatuses,
      pendingPayments,
      pendingReleases,
      releaseDecided,
      pendingUndos,
      undoDecided,
      riders,
      poolStats,
      // Only "clean" when nothing was waiting: the POS may then skip next time.
      ...(wantsInbox
        ? { inboxVersion: clientOrders.length === 0 ? inboxVersion : null, inboxSkipped }
        : {}),
      // This cloud understands "posOnHold" (order taken back on the POS).
      features: { posOnHold: true },
    });
  }
);

/**
 * Raise the shop's inbox version when an order gets something new for the POS
 * (a flag turns false: rider accept, status, payment, release or undo request).
 * Works for every writer (rider app, Analytics, bridge) without changing them.
 */
exports.restaurantPosInboxSignal = onDocumentWritten(
  { document: `${RESTAURANT_DELIVERY_ORDERS}/{orderId}`, region: "asia-south1" },
  async (event) => {
    const after = event.data?.after?.exists ? event.data.after.data() || {} : null;
    if (!after) return;
    const before = event.data?.before?.exists ? event.data.before.data() || {} : {};
    const clientId = String(after.clientId || "").trim();
    if (!clientId) return;
    const newlyPending = POS_PENDING_FLAGS.some((f) => after[f] === false && before[f] !== false);
    if (!newlyPending) return;
    await db
      .collection(POS_INBOX)
      .doc(clientId)
      .set(
        { version: admin.firestore.FieldValue.increment(1), updatedAt: Date.now() },
        { merge: true }
      );
  }
);

/**
 * Office has finished and checked a POS day: send it to the shop.
 * Raises that business date's version so the shop's POS pulls the day (office-pull).
 * Shop admin (assigned) or super admin. Pressing again sends the corrected day.
 */
exports.restaurantPosOfficeSendDay = onCall({ region: "asia-south1" }, async (request) => {
  const clientId = String(request.data?.clientId || "").trim();
  const date = String(request.data?.businessDate || "");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(clientId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new HttpsError("invalid-argument", "Shop and business date are required.");
  }
  const { uid, profile } = await assertShopAdmin(request, clientId);
  const ref = db.collection(POS_OFFICE).doc(clientId);
  await ref.set({
    d: { [date]: admin.firestore.FieldValue.increment(1) },
    sent: { [date]: { at: Date.now(), by: uid, byName: String(profile.displayName || profile.name || profile.email || "").slice(0, 80) } },
    updatedAt: Date.now(),
  }, { merge: true });
  // Supplier dues and staff balances for the shop's Pay out screen (name, code, amount only).
  // Read once per "Day checked": the shop's supplier / staff parties and their transactions.
  let duesNote = "";
  try {
    const dues = await posPartyDues(clientId);
    await ref.set({ duesVersion: admin.firestore.FieldValue.increment(1), dues }, { merge: true });
  } catch (err) {
    duesNote = "Supplier dues were not updated.";
    console.warn("restaurantPosOfficeSendDay dues failed", clientId, err?.message || err);
  }
  // Shop page (Basic shops, no GTCT POS) shows "Office checked" from the day summary.
  try {
    const sumRef = db.collection("pos_day_summaries").doc(`${clientId}_${date}`);
    if ((await sumRef.get()).exists) await sumRef.set({ officeCheckedAt: Date.now() }, { merge: true });
  } catch (err) {
    console.warn("officeCheckedAt not saved", clientId, date, err?.message || err);
  }
  // Items sold × recipes → what the sales should have used (for the usage report; stock is not changed).
  let usage = null;
  try {
    usage = await postPosSalesUsage(clientId, date, uid);
  } catch (err) {
    usage = { error: "Usage from sales was not worked out." };
    console.warn("restaurantPosOfficeSendDay usage failed", clientId, date, err?.message || err);
  }
  const snap = await ref.get();
  return { ok: true, version: Number(snap.data()?.d?.[date] || 0), sentAt: Date.now(), duesNote, usage };
});

/** Recipe key of a POS item (menu item + size). */
const posRecipeKey = (itemId, variantId) => `${String(itemId || "")}|${String(variantId || "")}`;

/**
 * POS sales → "should have used" (for the usage report; stock is NOT changed — staff usage entered by
 * hand stays the only thing that reduces stock, so nothing is taken out twice).
 * The day file's items sold × the shop's recipes (pos_recipes) give the ingredients the sales should
 * have used that day, saved in pos_usage_posts/{clientId}_{date}: lines { itemId: qty } and the items
 * sold behind each. Pressing "Day checked" again recalculates the day with the current recipes.
 */
async function postPosSalesUsage(clientId, date, uid) {
  const sumSnap = await db.collection(POS_DAY_SUMMARIES).doc(`${clientId}_${date}`).get();
  const sold = sumSnap.exists ? sumSnap.data()?.summary?.itemsSold : null;
  if (!Array.isArray(sold)) return { posted: 0, note: "This day file has no items sold (POS update needed)." };
  const recSnap = await db.collection("pos_recipes").where("clientId", "==", clientId).get();
  const recipes = new Map(recSnap.docs.map((d) => [d.data().key, d.data()]));
  const lines = {};
  const from = {};
  const noRecipe = [];
  for (const it of sold) {
    const r = recipes.get(posRecipeKey(it.itemId, it.variantId));
    if (!r || !Array.isArray(r.lines) || !r.lines.length) {
      noRecipe.push({ name: String(it.name || ""), qty: Number(it.qty || 0) });
      continue;
    }
    for (const l of r.lines) {
      const per = Number(l.qty);
      if (!l.itemId || !(per > 0)) continue;
      const use = Math.round(per * Number(it.qty || 0) * 10000) / 10000;
      lines[l.itemId] = Math.round(((lines[l.itemId] || 0) + use) * 10000) / 10000;
      (from[l.itemId] ||= []).length < 30 && from[l.itemId].push({ name: String(it.name || ""), qty: Number(it.qty || 0) });
    }
  }
  noRecipe.sort((a, b) => b.qty - a.qty);
  await db.collection("pos_usage_posts").doc(`${clientId}_${date}`).set({
    clientId, businessDate: date, lines, from, noRecipe: noRecipe.length, noRecipeTop: noRecipe.slice(0, 10), postedAt: Date.now(), postedBy: uid,
  });
  return { posted: Object.keys(lines).length, noRecipe: noRecipe.length, noRecipeTop: noRecipe.slice(0, 3).map((x) => x.name) };
}


/**
 * Shop page Pay out (Basic shops): suppliers and staff from Parties with what is due — the same
 * calculation as the dues list the office sends to a GTCT POS. Shop admin / admin / super admin,
 * or staff with the Shop page.
 */
exports.shopDues = onCall({ region: "asia-south1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "You must be logged in.");
  const clientId = String(request.data?.clientId || "").trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(clientId)) throw new HttpsError("invalid-argument", "Shop is required.");
  const user = (await db.collection("users").doc(request.auth.uid).get()).data() || {};
  const role = String(user.role || "");
  const shops = Array.isArray(user.assignedShops) ? user.assignedShops : [];
  const allowed = user.isActive !== false && (role === "super_admin"
    || (["admin", "shop_admin"].includes(role) && shops.includes(clientId))
    || (role === "staff" && shops.includes(clientId) && user.shopMoney === true));
  if (!allowed) throw new HttpsError("permission-denied", "You cannot see this shop's dues.");
  return posPartyDues(clientId);
});

/** Banks of a shop day: card sales from the Z-report, plus banks used only by payouts / transfers (0 sales), like the POS. */
function shopDayBanks(z, payouts, transfers) {
  const out = new Map();
  for (const b of z.banks || []) {
    const c = Math.round(Number(b.cents) || 0);
    if (c > 0) out.set(b.accountId, { accountId: b.accountId, label: String(b.label || ""), cents: (out.get(b.accountId)?.cents || 0) + c });
  }
  const used = (id, label) => { if (id && !out.has(id)) out.set(id, { accountId: id, label: String(label || ""), cents: 0 }); };
  for (const p of payouts) if (p.status === "ACTIVE") for (const x of p.parts || []) if (x.account === "BANK") used(x.bankAccountId, x.bankName);
  for (const t of transfers) if (t.status === "ACTIVE") for (const side of [t.from, t.to]) if (side?.account === "BANK") used(side.bankAccountId, side.label);
  return [...out.values()];
}

/**
 * Shop page (Basic package, no GTCT POS): close a shop day.
 * Builds the same day summary a GTCT POS sends (pos_day_summaries, amounts in minor units) from
 * shop_days / shop_payouts / shop_transfers, so the office's Z-Report day card (Fill from POS,
 * payouts, transfers, counts, Day checked) works unchanged. Links each bank account and credit
 * customer to itself (pos_party_links). Shop admin, admin, super admin, or staff with shopMoney.
 */
exports.shopCloseDay = onCall({ region: "asia-south1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "You must be logged in.");
  const clientId = String(request.data?.clientId || "").trim();
  const date = String(request.data?.businessDate || "");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(clientId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new HttpsError("invalid-argument", "Shop and business date are required.");
  }
  const uid = request.auth.uid;
  const user = (await db.collection("users").doc(uid).get()).data() || {};
  const role = String(user.role || "");
  const shops = Array.isArray(user.assignedShops) ? user.assignedShops : [];
  const allowed = user.isActive !== false && (role === "super_admin"
    || (["admin", "shop_admin"].includes(role) && shops.includes(clientId))
    || (role === "staff" && shops.includes(clientId) && user.shopMoney === true));
  if (!allowed) throw new HttpsError("permission-denied", "You cannot close this shop's day.");

  const dayRef = db.collection("shop_days").doc(`${clientId}_${date}`);
  const daySnap = await dayRef.get();
  if (!daySnap.exists) throw new HttpsError("not-found", "This day was not opened.");
  const day = daySnap.data() || {};
  if (!day.z || !(Number(day.z.totalCents) >= 0) || !day.z.docId) throw new HttpsError("failed-precondition", "Enter the Z-report (with its photo) first.");
  if (!day.closing?.lines?.length) throw new HttpsError("failed-precondition", "Do the closing count first.");
  const client = (await db.collection("clients").doc(clientId).get()).data() || {};
  // Only Basic shops: a GTCT POS shop's day comes from the POS and must never be replaced from here.
  if (client.moneyEntry !== "WEB") throw new HttpsError("failed-precondition", "This shop sends its day from the GTCT POS.");
  const [paySnap, trSnap] = await Promise.all([
    db.collection("shop_payouts").where("clientId", "==", clientId).where("businessDate", "==", date).get(),
    db.collection("shop_transfers").where("clientId", "==", clientId).where("businessDate", "==", date).get(),
  ]);
  const payouts = paySnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.no || 0) - (b.no || 0));
  const transfers = trSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.no || 0) - (b.no || 0));
  const z = day.z;
  const cents = (v) => Math.round(Number(v) || 0);
  const keyOf = (side) => (side.account === "BANK" ? `BANK:${side.bankAccountId}` : side.account);
  // Movements per account key (payouts out, transfers in / out, Z-report sales in).
  const move = { DRAWER: cents(z.cashCents) };
  for (const b of z.banks || []) move[`BANK:${b.accountId}`] = (move[`BANK:${b.accountId}`] || 0) + cents(b.cents);
  let payCash = 0;
  for (const p of payouts) {
    if (p.status !== "ACTIVE") continue;
    for (const x of p.parts || []) {
      const k = x.account === "CASH" ? "DRAWER" : x.account === "PETTY" ? "PETTY" : `BANK:${x.bankAccountId}`;
      move[k] = (move[k] || 0) - cents(x.cents);
      if (x.account === "CASH") payCash += cents(x.cents);
    }
  }
  let trDrawer = 0;
  for (const t of transfers) {
    if (t.status !== "ACTIVE") continue;
    move[keyOf(t.from)] = (move[keyOf(t.from)] || 0) - cents(t.cents);
    move[keyOf(t.to)] = (move[keyOf(t.to)] || 0) + cents(t.cents);
    if (t.from.account === "DRAWER") trDrawer -= cents(t.cents);
    if (t.to.account === "DRAWER") trDrawer += cents(t.cents);
  }
  const openLines = day.opening?.lines || [];
  let closeLines = day.closing?.lines || [];
  let expected = null;
  if (openLines.length) {
    expected = {};
    const keys = new Set([...openLines.map((l) => l.key), ...closeLines.map((l) => l.key)]);
    const openBy = new Map(openLines.map((l) => [l.key, cents(l.cents)]));
    for (const k of keys) expected[k] = (openBy.get(k) || 0) + (move[k] || 0);
  }
  // Locker is not counted every time: when it was not entered, the closing locker is worked out (opening + transfers), as on the POS.
  if (!closeLines.some((l) => l.key === "LOCKER")) {
    const openLocker = openLines.find((l) => l.key === "LOCKER");
    const worked = (openLocker ? cents(openLocker.cents) : 0) + (move.LOCKER || 0);
    closeLines = [...closeLines, { key: "LOCKER", label: openLocker?.label || "Locker", cents: worked, lastCloseCents: null, note: "Not counted (worked out)" }];
    if (expected) expected.LOCKER = worked;
  }
  const bankCents = (z.banks || []).reduce((n, b) => n + cents(b.cents), 0);
  const creditCents = (z.credit || []).reduce((n, c) => n + cents(c.cents), 0);
  const total = cents(z.totalCents);
  const cashInHand = { billsCents: cents(z.cashCents), creditCollectedCents: 0, advanceInCents: 0, advanceOutCents: 0, riderBankCents: 0,
    payoutsCents: payCash, officeCents: 0, transfersCents: trDrawer, totalCents: cents(z.cashCents) - payCash + trDrawer };
  const countOf = (c, kind) => (c ? { countId: `${dayRef.id}:${kind}`, shiftId: dayRef.id, businessDate: date, kind, source: c.source || "ADMIN",
    note: String(c.note || ""), countedBy: String(c.countedBy || ""), at: c.at || null,
    lines: (c.lines || []).map((l) => ({ key: l.key, label: l.label, cents: cents(l.cents), lastCloseCents: l.lastCloseCents == null ? null : cents(l.lastCloseCents), note: String(l.note || "") })) } : null);
  const summary = {
    v: 1, source: "WEB", businessDate: date, generatedAt: new Date().toISOString(),
    shopName: String(client.name || ""), currency: String(client.currency || ""), currencyDecimals: Number(client.currencyDecimals ?? 3),
    orderCount: cents(z.billCount), goodsCents: total + cents(z.discountCents), discountCents: cents(z.discountCents), taxCents: 0, deliveryCents: 0,
    totalCents: total, grossSalesCents: total, creditSalesCents: creditCents, netSalesCents: total - creditCents,
    cashCents: cents(z.cashCents), bankCents, advanceUsedCents: 0, outstandingCents: 0,
    banks: shopDayBanks(z, payouts, transfers).map((b) => ({ accountId: b.accountId, label: b.label, billsCents: b.cents,
      riderCents: 0, receiptsCents: 0, advanceCents: 0, totalCents: b.cents })),
    creditCustomers: (z.credit || []).filter((c) => cents(c.cents) > 0).map((c) => ({ posCustomerId: c.partyId, customerCode: String(c.code || ""), name: String(c.name || ""), cents: cents(c.cents) })),
    advanceUsed: [], money: [],
    transfers: transfers.map((t) => ({ id: `TR:${t.id}`, no: t.no, type: t.type, ...(Array.isArray(t.legs) ? { legs: t.legs } : {}),
      from: t.from, to: t.to, cents: cents(t.cents), note: String(t.note || ""), posDocId: t.posDocId || "", status: t.status,
      cancelReason: String(t.cancelReason || ""), by: String(t.createdByName || ""), createdAt: t.createdAtMs ? new Date(t.createdAtMs).toISOString() : "" })),
    counts: [{ shiftId: dayRef.id, status: "CLOSED", openedAt: day.openedAtMs ? new Date(day.openedAtMs).toISOString() : null,
      closedAt: new Date().toISOString(), open: countOf(day.opening, "OPEN"), close: countOf({ ...day.closing, lines: closeLines }, "CLOSE"), expected }],
    payouts: payouts.map((p) => ({ id: `PO:${p.id}`, no: p.no, kind: p.kind, totalCents: cents(p.totalCents),
      parts: (p.parts || []).map((x) => ({ account: x.account, bankAccountId: x.bankAccountId || "", bankName: String(x.bankName || ""), cents: cents(x.cents) })),
      note: String(p.note || ""), posDocId: p.posDocId || "", detailsStatus: "NEEDS_DETAILS", status: p.status, cancelReason: String(p.cancelReason || ""),
      by: String(p.createdByName || ""), createdAt: p.createdAtMs ? new Date(p.createdAtMs).toISOString() : "",
      // Pay out (supplier / salary / advance / fixed bill) as the POS sends it; quick payout keeps payTo + month.
      ...(p.payType ? { payType: p.payType, payTo: p.payTo || null, payMonth: String(p.payMonth || ""),
        billName: p.payType === "BILL" ? String(p.billName || p.payTo?.name || "") : "", billCategory: p.payType === "BILL" ? String(p.billCategory || "") : "" }
        : p.payTo ? { payTo: p.payTo, payMonth: String(p.payMonth || "") } : {}),
      ...(p.billNo ? { billNo: String(p.billNo) } : {}) })),
    creditCollected: null, advance: null, cashInHand, byOrderType: [], voids: { count: 0, cents: 0 },
    zReport: { docId: z.docId, by: String(z.by || ""), at: z.at || null },
  };
  // Each bank account and credit customer is linked to itself (same ids as in Analytics).
  const links = [];
  for (const b of summary.banks) links.push({ id: `${clientId}_bank:${b.accountId}`, posCustomerId: `bank:${b.accountId}`, partyId: b.accountId, partyName: b.label });
  for (const p of payouts) for (const x of p.parts || []) if (x.account === "BANK" && x.bankAccountId) links.push({ id: `${clientId}_bank:${x.bankAccountId}`, posCustomerId: `bank:${x.bankAccountId}`, partyId: x.bankAccountId, partyName: String(x.bankName || "") });
  for (const t of transfers) for (const side of [t.from, t.to]) if (side?.account === "BANK" && side.bankAccountId) links.push({ id: `${clientId}_bank:${side.bankAccountId}`, posCustomerId: `bank:${side.bankAccountId}`, partyId: side.bankAccountId, partyName: String(side.label || "") });
  for (const c of summary.creditCustomers) links.push({ id: `${clientId}_${c.posCustomerId}`, posCustomerId: c.posCustomerId, partyId: c.posCustomerId, partyName: c.name });
  const batch = db.batch();
  const seen = new Set();
  for (const l of links) {
    if (seen.has(l.id)) continue;
    seen.add(l.id);
    batch.set(db.collection("pos_party_links").doc(l.id), { clientId, posCustomerId: l.posCustomerId, partyId: l.partyId, partyName: l.partyName, auto: "shop" }, { merge: true });
  }
  batch.set(db.collection(POS_DAY_SUMMARIES).doc(`${clientId}_${date}`), {
    clientId, businessDate: date, summary, filePath: "", source: "WEB", receivedAt: Date.now(), sendCount: admin.firestore.FieldValue.increment(1),
  }, { merge: true });
  batch.set(db.collection("shop_money_state").doc(clientId), {
    lastClose: { businessDate: date, lines: closeLines.map((l) => ({ key: l.key, label: l.label, cents: cents(l.cents) })) }, updatedAt: Date.now(),
  }, { merge: true });
  batch.update(dayRef, { "closing.lines": closeLines, status: "CLOSED", closedAtMs: Date.now(), closedBy: uid, closedByName: String(user.displayName || user.name || "").slice(0, 80) });
  await batch.commit();
  return { ok: true, expected, payouts: payouts.length, transfers: transfers.length };
});

/**
 * Party balances like Analytics' partyBalance.js (computePartyBalances):
 * payable = credit purchases + credit expenses − payments (loans apart). For staff a negative
 * balance is advance taken. Suppliers (Supplier / Vendor / Both) and Employees, active only.
 */
async function posPartyDues(clientId) {
  const partiesSnap = await db.collection("parties").where("clientId", "==", clientId).get();
  const want = [];
  for (const d of partiesSnap.docs) {
    const p = d.data() || {};
    const type = String(p.type || "").trim().toLowerCase();
    if (p.isActive === false || String(p.status || "").toUpperCase() === "INACTIVE") continue;
    const kind = ["supplier", "vendor", "both"].includes(type) ? "suppliers" : type === "employee" ? "staff" : "";
    if (!kind) continue;
    want.push({ kind, id: d.id, code: String(p.partyCode || p.code || "").trim().slice(0, 40), name: String(p.name || "").trim().slice(0, 120) });
  }
  const pay = new Map(want.map((w) => [w.id, 0]));
  const ids = want.map((w) => w.id);
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  for (let i = 0; i < ids.length; i += 30) {
    const txns = await db.collection("transactions").where("clientId", "==", clientId).where("partyId", "in", ids.slice(i, i + 30)).get();
    for (const t of txns.docs) {
      const v = t.data() || {};
      const status = String(v.status || "POSTED").toUpperCase();
      if (["DRAFT", "VOID", "CANCELLED", "REVERSED", "DELETED"].includes(status) || v.internalTransfer === true) continue;
      if (String(v.category || "").toLowerCase().includes("loan") || String(v.liabilityType || "").toUpperCase() === "LOAN") continue;
      const type = String(v.type || "").trim().toLowerCase();
      const mode = String(v.mode || v.paymentMode || "").trim().toLowerCase().replaceAll(" ", "_");
      let amount = num(v.amountIn) > 0 ? num(v.amountIn) : num(v.amountOut) > 0 ? num(v.amountOut) : num(v.totalAmount);
      // Supplier discount reduces what is owed (same as Party Reports).
      const disc = num(v.discountAmount ?? v.discountAmt ?? v.discount?.amount);
      const discSide = String(v.discountSide ?? v.discountPartySide ?? v.discount?.side ?? "").trim().toLowerCase();
      if (v.discountEnabled && disc > 0 && discSide === "supplier") amount = Math.max(0, amount - disc);
      let delta = 0;
      if ((type.startsWith("pur") || type.startsWith("exp")) && mode === "credit") delta = amount;
      else if (type.startsWith("pay")) delta = -amount;
      if (delta && pay.has(v.partyId)) pay.set(v.partyId, pay.get(v.partyId) + delta);
    }
  }
  const round = (n) => Math.round(n * 1000) / 1000;
  const out = { asOf: new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10), suppliers: [], staff: [] };
  for (const w of want) {
    if (!w.name) continue;
    out[w.kind].push({ id: w.id, code: w.code, name: w.name, balance: round(pay.get(w.id) || 0) });
  }
  out.suppliers = out.suppliers.slice(0, 1000);
  out.staff = out.staff.slice(0, 1000);
  return out;
}

/**
 * Super admin: create a one-time activation code for a shop's POS.
 * The code is returned once and only its hash is stored.
 */
exports.createRestaurantPosActivationCode = onCall({ region: "asia-south1" }, async (request) => {
  const { uid } = await assertSuperAdmin(request);
  const clientId = String(request.data?.clientId || "").trim();
  const label = String(request.data?.label || "").trim().slice(0, 60);
  const hours = Math.min(72, Math.max(1, Number(request.data?.validHours || 24) || 24));
  if (!clientId) throw new HttpsError("invalid-argument", "Choose a shop (clientId).");
  const client = await db.collection("clients").doc(clientId).get();
  if (!client.exists) throw new HttpsError("not-found", "Shop not found.");
  const code = newPosActivationCode();
  const now = Date.now();
  const expiresAt = now + hours * 60 * 60 * 1000;
  await db.collection(RESTAURANT_POS_CODES).doc(sha256Hex(code)).set({
    clientId,
    label,
    createdBy: uid,
    createdAt: now,
    expiresAt,
    usedAt: null,
    usedByDeviceId: "",
  });
  return {
    code: formatPosCode(code),
    clientId,
    clientName: String(client.data()?.name || client.data()?.shopName || clientId),
    expiresAt,
  };
});

/**
 * POS (no Firebase login): exchange a one-time code for this POS's own key.
 * Body: { code, deviceLabel }. Each code works once and expires.
 */
exports.activateRestaurantPos = onRequest({ region: "asia-south1" }, async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "POST only" });
    return;
  }
  const code = normalizePosCode(req.body?.code);
  const deviceLabel = String(req.body?.deviceLabel || "").trim().slice(0, 60);
  const invalid = async () => {
    await new Promise((r) => setTimeout(r, 600)); // slow down guessing
    res.status(400).json({ error: "This activation code is not valid, already used, or expired." });
  };
  if (code.length !== POS_CODE_LENGTH) {
    await invalid();
    return;
  }
  const codeRef = db.collection(RESTAURANT_POS_CODES).doc(sha256Hex(code));
  const deviceId = `pos_${crypto.randomBytes(12).toString("base64url")}`;
  const deviceKey = crypto.randomBytes(32).toString("base64url");
  let result = null;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(codeRef);
    if (!snap.exists) return;
    const row = snap.data() || {};
    const now = Date.now();
    if (row.usedAt || Number(row.expiresAt || 0) < now || !row.clientId) return;
    tx.set(db.collection(RESTAURANT_POS_DEVICES).doc(deviceId), {
      clientId: row.clientId,
      keyHash: sha256Hex(deviceKey),
      label: deviceLabel || row.label || "",
      activatedAt: now,
      activatedByCodeCreator: row.createdBy || "",
      revokedAt: null,
      lastSeenAt: null,
    });
    tx.set(codeRef, { usedAt: now, usedByDeviceId: deviceId }, { merge: true });
    result = { clientId: row.clientId };
  });
  if (!result) {
    await invalid();
    return;
  }
  const client = await db.collection("clients").doc(result.clientId).get();
  res.status(200).json({
    ok: true,
    clientId: result.clientId,
    clientName: String(client.data()?.name || client.data()?.shopName || result.clientId),
    deviceId,
    deviceKey,
  });
});

/** Super admin: list activated POS devices (no keys) and open codes for a shop. */
exports.listRestaurantPos = onCall({ region: "asia-south1" }, async (request) => {
  await assertSuperAdmin(request);
  const clientId = String(request.data?.clientId || "").trim();
  let devQuery = db.collection(RESTAURANT_POS_DEVICES);
  let codeQuery = db.collection(RESTAURANT_POS_CODES);
  if (clientId) {
    devQuery = devQuery.where("clientId", "==", clientId);
    codeQuery = codeQuery.where("clientId", "==", clientId);
  }
  const [devices, codes] = await Promise.all([devQuery.limit(200).get(), codeQuery.limit(200).get()]);
  const now = Date.now();
  return {
    devices: devices.docs.map((d) => {
      const x = d.data() || {};
      return {
        deviceId: d.id,
        clientId: x.clientId,
        label: x.label || "",
        activatedAt: x.activatedAt || null,
        lastSeenAt: x.lastSeenAt || null,
        revokedAt: x.revokedAt || null,
      };
    }),
    openCodes: codes.docs
      .map((d) => d.data() || {})
      .filter((x) => !x.usedAt && Number(x.expiresAt || 0) > now)
      .map((x) => ({ clientId: x.clientId, label: x.label || "", createdAt: x.createdAt, expiresAt: x.expiresAt })),
  };
});

/** Super admin: block one POS immediately (other shops are not affected). */
exports.revokeRestaurantPos = onCall({ region: "asia-south1" }, async (request) => {
  const { uid } = await assertSuperAdmin(request);
  const deviceId = String(request.data?.deviceId || "").trim();
  if (!/^pos_[A-Za-z0-9_-]{8,40}$/.test(deviceId)) {
    throw new HttpsError("invalid-argument", "Invalid POS id.");
  }
  const ref = db.collection(RESTAURANT_POS_DEVICES).doc(deviceId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "POS not found.");
  await ref.set({ revokedAt: Date.now(), revokedBy: uid }, { merge: true });
  return { ok: true };
});

/* ---------- POS licences: plans, prices per currency, payments, signed licence ----------
 * Super admin keeps one licence per shop (clientId): plan, monthly/yearly, billing
 * currency and a paid-until date (inclusive, shop calendar day). Each payment moves
 * the date forward. The POS fetches its licence every few hours from
 * restaurantPosLicense, signed with POS_LICENSE_PRIVATE_KEY (functions/.env); the POS
 * only holds the public key, so it can check a licence but never make one.
 */
const POS_LICENSES = "restaurant_pos_licenses";
// Top-level (not a sub-collection) so range / per-shop queries need no custom index.
const POS_PAYMENTS = "restaurant_pos_payments";
const POS_PLAN_IDS = ["starter", "standard", "pro"];
const POS_DEFAULT_PLANS = {
  starter: { name: "Starter", secondPcs: 0, riders: false, callerId: false },
  standard: { name: "Standard", secondPcs: 1, riders: true, callerId: true },
  pro: { name: "Pro", secondPcs: 5, riders: true, callerId: true },
};
const POS_GRACE_DAYS = 7;
const POS_DUE_DAYS = 7;
const posLicensePrivateKey = defineString("POS_LICENSE_PRIVATE_KEY", { default: "" });
const posPlansRef = () => db.collection("restaurant_pos_config").doc("plans");

function posDateOk(v) {
  const s = String(v || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function posTodayUtc() {
  return new Date().toISOString().slice(0, 10);
}

/** YYYY-MM-DD + n months (day clamped: 31 Jan + 1 month = 28/29 Feb). */
function posAddMonths(day, months) {
  const [y, m, d] = day.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

function posDaysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/** Active | due | grace | readonly | stopped | none — by the UTC calendar (admin view only). */
function posLicenseState(lic, today = posTodayUtc()) {
  if (!lic || !lic.plan) return "none";
  if (lic.status === "stopped") return "stopped";
  if (!posDateOk(lic.paidUntil)) return "readonly";
  const left = posDaysBetween(today, lic.paidUntil);
  if (left >= 0) return left <= POS_DUE_DAYS ? "due" : "active";
  return -left <= POS_GRACE_DAYS ? "grace" : "readonly";
}

function posCleanPlans(raw) {
  const plans = {};
  for (const id of POS_PLAN_IDS) {
    const src = { ...POS_DEFAULT_PLANS[id], ...((raw && raw[id]) || {}) };
    plans[id] = {
      name: String(src.name || POS_DEFAULT_PLANS[id].name).slice(0, 30),
      secondPcs: Math.max(0, Math.min(50, Math.trunc(Number(src.secondPcs) || 0))),
      riders: Boolean(src.riders),
      callerId: Boolean(src.callerId),
    };
  }
  return plans;
}

function posCleanCurrencies(raw) {
  const out = {};
  for (const [code0, cur] of Object.entries(raw || {}).slice(0, 30)) {
    const code = String(code0 || "").toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) continue;
    const decimals = Math.max(0, Math.min(3, Math.trunc(Number(cur?.decimals ?? 2))));
    const prices = {};
    for (const id of POS_PLAN_IDS) {
      const p = cur?.prices?.[id] || {};
      const num = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Math.max(0, Number(v)));
      prices[id] = { monthly: num(p.monthly), yearly: num(p.yearly) };
    }
    out[code] = {
      decimals,
      taxPercent: Math.max(0, Math.min(50, Number(cur?.taxPercent) || 0)),
      prices,
    };
  }
  return out;
}

async function posReadPlans() {
  const snap = await posPlansRef().get();
  const data = snap.exists ? snap.data() || {} : {};
  return { plans: posCleanPlans(data.plans), currencies: posCleanCurrencies(data.currencies) };
}

/** Super admin: plans, prices, every shop with its licence and main PC. */
exports.getPosLicensing = onCall({ region: "asia-south1" }, async (request) => {
  await assertSuperAdmin(request);
  const [cfg, clients, licences, devices] = await Promise.all([
    posReadPlans(),
    db.collection("clients").limit(500).get(),
    db.collection(POS_LICENSES).limit(500).get(),
    db.collection(RESTAURANT_POS_DEVICES).limit(1000).get(),
  ]);
  const licById = new Map(licences.docs.map((d) => [d.id, d.data() || {}]));
  const devByClient = new Map();
  for (const d of devices.docs) {
    const x = d.data() || {};
    if (x.revokedAt || !x.clientId) continue;
    const prev = devByClient.get(x.clientId);
    if (!prev || Number(x.activatedAt || 0) > Number(prev.activatedAt || 0)) {
      devByClient.set(x.clientId, { deviceId: d.id, label: x.label || "", activatedAt: x.activatedAt || null, lastSeenAt: x.lastSeenAt || null });
    }
  }
  const today = posTodayUtc();
  const shops = clients.docs.map((d) => {
    const c = d.data() || {};
    const lic = licById.get(d.id) || null;
    return {
      clientId: d.id,
      name: String(c.name || c.shopName || d.id),
      shopCurrency: String(c.currency || c.currencyCode || "").toUpperCase(),
      licence: lic
        ? {
            plan: lic.plan || "",
            billing: lic.billing || "",
            currency: lic.currency || "",
            paidUntil: lic.paidUntil || "",
            status: lic.status || "active",
            lastCheckAt: lic.lastCheckAt || null,
            updatedAt: lic.updatedAt || null,
          }
        : null,
      state: posLicenseState(lic, today),
      device: devByClient.get(d.id) || null,
    };
  });
  shops.sort((a, b) => a.name.localeCompare(b.name));
  return { ...cfg, shops, today, graceDays: POS_GRACE_DAYS, dueDays: POS_DUE_DAYS };
});

/** Super admin: plan names/limits and prices per currency. */
exports.savePosPlans = onCall({ region: "asia-south1" }, async (request) => {
  const { uid } = await assertSuperAdmin(request);
  const plans = posCleanPlans(request.data?.plans);
  const currencies = posCleanCurrencies(request.data?.currencies);
  await posPlansRef().set({ plans, currencies, updatedAt: Date.now(), updatedBy: uid });
  return { ok: true, plans, currencies };
});

function posCheckClientId(v) {
  const clientId = String(v || "").trim();
  if (!clientId || clientId.length > 120 || clientId.includes("/")) {
    throw new HttpsError("invalid-argument", "Choose a shop.");
  }
  return clientId;
}

async function posLicenceEvent(clientId, event) {
  await db.collection(POS_LICENSES).doc(clientId).collection("history").add({ ...event, at: Date.now() });
}

/** Super admin: set plan / billing / currency / paid-until by hand, or stop / restart. */
exports.savePosLicense = onCall({ region: "asia-south1" }, async (request) => {
  const { uid } = await assertSuperAdmin(request);
  const clientId = posCheckClientId(request.data?.clientId);
  const plan = String(request.data?.plan || "");
  const billing = String(request.data?.billing || "");
  const currency = String(request.data?.currency || "").toUpperCase();
  const paidUntil = String(request.data?.paidUntil || "");
  const status = request.data?.status === "stopped" ? "stopped" : "active";
  if (!POS_PLAN_IDS.includes(plan)) throw new HttpsError("invalid-argument", "Choose a plan.");
  if (!["monthly", "yearly"].includes(billing)) throw new HttpsError("invalid-argument", "Choose monthly or yearly.");
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpsError("invalid-argument", "Choose the billing currency.");
  if (!posDateOk(paidUntil)) throw new HttpsError("invalid-argument", "Enter the paid-until date.");
  const client = await db.collection("clients").doc(clientId).get();
  if (!client.exists) throw new HttpsError("not-found", "Shop not found.");
  const now = Date.now();
  await db.collection(POS_LICENSES).doc(clientId).set(
    { clientId, plan, billing, currency, paidUntil, status, updatedAt: now, updatedBy: uid },
    { merge: true }
  );
  await posLicenceEvent(clientId, { kind: status === "stopped" ? "STOPPED" : "SET", plan, billing, currency, paidUntil, by: uid, note: String(request.data?.note || "").slice(0, 200) });
  return { ok: true };
});

/** Super admin: a payment moves paid-until forward by 1 month or 1 year. */
exports.recordPosPayment = onCall({ region: "asia-south1" }, async (request) => {
  const { uid } = await assertSuperAdmin(request);
  const clientId = posCheckClientId(request.data?.clientId);
  const plan = String(request.data?.plan || "");
  const period = request.data?.period === "year" ? "year" : request.data?.period === "month" ? "month" : "";
  const currency = String(request.data?.currency || "").toUpperCase();
  const amount = Number(request.data?.amount);
  const inrRaw = request.data?.inrReceived;
  const inrReceived = inrRaw === "" || inrRaw == null ? null : Number(inrRaw);
  if (!POS_PLAN_IDS.includes(plan)) throw new HttpsError("invalid-argument", "Choose a plan.");
  if (!period) throw new HttpsError("invalid-argument", "Choose 1 month or 1 year.");
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpsError("invalid-argument", "Choose the currency.");
  if (!Number.isFinite(amount) || amount < 0) throw new HttpsError("invalid-argument", "Enter the amount received.");
  if (inrReceived != null && (!Number.isFinite(inrReceived) || inrReceived < 0)) {
    throw new HttpsError("invalid-argument", "INR received must be a number.");
  }
  const client = await db.collection("clients").doc(clientId).get();
  if (!client.exists) throw new HttpsError("not-found", "Shop not found.");
  const ref = db.collection(POS_LICENSES).doc(clientId);
  const payRef = db.collection(POS_PAYMENTS).doc();
  const now = Date.now();
  const today = posTodayUtc();
  let result = null;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const lic = snap.exists ? snap.data() || {} : {};
    // Renewing early adds to the current date; after expiry the new period starts today.
    const from = posDateOk(lic.paidUntil) && lic.paidUntil >= today ? lic.paidUntil : today;
    const paidUntil = posAddMonths(from, period === "year" ? 12 : 1);
    tx.set(
      ref,
      {
        clientId,
        plan,
        billing: period === "year" ? "yearly" : "monthly",
        currency,
        paidUntil,
        status: "active",
        updatedAt: now,
        updatedBy: uid,
      },
      { merge: true }
    );
    tx.set(payRef, {
      clientId,
      plan,
      period,
      currency,
      amount,
      inrReceived,
      reference: String(request.data?.reference || "").slice(0, 120),
      fromDate: from,
      paidUntil,
      recordedAt: now,
      recordedBy: uid,
    });
    result = { paidUntil, from };
  });
  await posLicenceEvent(clientId, { kind: "PAYMENT", plan, period, currency, amount, paidUntil: result.paidUntil, by: uid });
  return { ok: true, ...result };
});

/** Super admin: payments of one shop (newest first). */
exports.listPosPayments = onCall({ region: "asia-south1" }, async (request) => {
  await assertSuperAdmin(request);
  const clientId = posCheckClientId(request.data?.clientId);
  const snap = await db.collection(POS_PAYMENTS).where("clientId", "==", clientId).limit(300).get();
  const payments = snap.docs
    .map((d) => ({ id: d.id, ...(d.data() || {}) }))
    .sort((a, b) => Number(b.recordedAt || 0) - Number(a.recordedAt || 0))
    .slice(0, 50);
  return { payments };
});

/** Super admin: payments of all shops in a date range (for the income summary). */
exports.posPaymentSummary = onCall({ region: "asia-south1" }, async (request) => {
  await assertSuperAdmin(request);
  const from = Number(request.data?.fromMs) || Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1);
  const to = Number(request.data?.toMs) || Date.now() + 1;
  const snap = await db.collection(POS_PAYMENTS).where("recordedAt", ">=", from).where("recordedAt", "<", to).limit(2000).get();
  const byCurrency = {};
  let inr = 0;
  let count = 0;
  for (const d of snap.docs) {
    const p = d.data() || {};
    byCurrency[p.currency] = (byCurrency[p.currency] || 0) + Number(p.amount || 0);
    if (Number.isFinite(Number(p.inrReceived))) inr += Number(p.inrReceived || 0);
    count += 1;
  }
  return { from, to, count, byCurrency, inrReceived: inr };
});

/** Super admin: the shop moves to a new PC — old POS keys stop, a new one-time code is made. */
exports.movePosLicense = onCall({ region: "asia-south1" }, async (request) => {
  const { uid } = await assertSuperAdmin(request);
  const clientId = posCheckClientId(request.data?.clientId);
  const client = await db.collection("clients").doc(clientId).get();
  if (!client.exists) throw new HttpsError("not-found", "Shop not found.");
  const devices = await db.collection(RESTAURANT_POS_DEVICES).where("clientId", "==", clientId).limit(50).get();
  const now = Date.now();
  let revoked = 0;
  for (const d of devices.docs) {
    if ((d.data() || {}).revokedAt) continue;
    await d.ref.set({ revokedAt: now, revokedBy: uid, revokedReason: "moved" }, { merge: true });
    revoked += 1;
  }
  const code = newPosActivationCode();
  const expiresAt = now + 72 * 60 * 60 * 1000;
  await db.collection(RESTAURANT_POS_CODES).doc(sha256Hex(code)).set({
    clientId,
    label: "Moved to new PC",
    createdBy: uid,
    createdAt: now,
    expiresAt,
    usedAt: null,
    usedByDeviceId: "",
  });
  await posLicenceEvent(clientId, { kind: "MOVED", revokedDevices: revoked, by: uid });
  return { ok: true, revoked, code: formatPosCode(code), expiresAt };
});

/**
 * POS: fetch this shop's signed licence (every few hours, and right after activation).
 * Auth: the POS's own key (X-GTCT-DEVICE-ID / -KEY), or the shared bridge key + clientId.
 */
exports.restaurantPosLicense = onRequest({ region: "asia-south1" }, async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "POST only" });
    return;
  }
  let clientId = "";
  let deviceId = "";
  if (req.get("X-GTCT-DEVICE-ID")) {
    const device = await verifyRestaurantPosDevice(req.get("X-GTCT-DEVICE-ID"), req.get("X-GTCT-DEVICE-KEY"));
    if (!device) {
      res.status(401).json({ error: "Unauthorized POS. Activate it again with a new code." });
      return;
    }
    clientId = device.clientId;
    deviceId = String(req.get("X-GTCT-DEVICE-ID"));
  } else {
    const expected = String(restaurantBridgeSecret.value() || "").trim();
    const provided = String(req.get("X-GTCT-BRIDGE-SECRET") || "").trim();
    if (!expected || provided !== expected) {
      res.status(401).json({ error: "Unauthorized." });
      return;
    }
    clientId = String(req.body?.clientId || "").trim();
    if (!clientId || clientId.includes("/")) {
      res.status(400).json({ error: "clientId is required." });
      return;
    }
  }
  const ref = db.collection(POS_LICENSES).doc(clientId);
  const [snap, cfg, client] = await Promise.all([ref.get(), posReadPlans(), db.collection("clients").doc(clientId).get()]);
  const now = Date.now();
  if (!snap.exists || !snap.data()?.plan) {
    res.status(200).json({ ok: true, licensed: false, serverTime: now });
    return;
  }
  const lic = snap.data() || {};
  const keyB64 = String(posLicensePrivateKey.value() || "").trim();
  if (!keyB64) {
    res.status(503).json({ error: "Licensing is not configured." });
    return;
  }
  const plan = cfg.plans[lic.plan] || POS_DEFAULT_PLANS.starter;
  const payload = {
    v: 1,
    clientId,
    shopName: String(client.data()?.name || client.data()?.shopName || clientId).slice(0, 80),
    deviceId,
    plan: lic.plan,
    planName: plan.name,
    features: { secondPcs: plan.secondPcs, riders: plan.riders, callerId: plan.callerId },
    billing: lic.billing || "",
    paidUntil: lic.paidUntil || "",
    status: lic.status === "stopped" ? "stopped" : "active",
    graceDays: POS_GRACE_DAYS,
    dueDays: POS_DUE_DAYS,
    issuedAt: now,
  };
  const body = JSON.stringify(payload);
  const key = crypto.createPrivateKey({ key: Buffer.from(keyB64, "base64"), format: "der", type: "pkcs8" });
  const signature = crypto.sign(null, Buffer.from(body, "utf8"), key).toString("base64");
  if (!lic.lastCheckAt || now - Number(lic.lastCheckAt) > 60 * 60 * 1000) {
    await ref.set({ lastCheckAt: now, lastCheckDeviceId: deviceId }, { merge: true });
  }
  res.status(200).json({ ok: true, licensed: true, license: body, signature, serverTime: now });
});

/* ---------- Restaurant POS → Analytics: day close + weekly backup ----------
 * Additive only. The POS sends, when a shift closes:
 *   ?action=day          JSON { clientId, businessDate, summary, file (base64 gzip), sha256 }
 * and once a week an encrypted full backup in parts:
 *   ?action=backup-part  binary body, query clientId / week / part / parts
 *   ?action=backup-done  JSON { clientId, week, parts, bytes, sha256, keyId }
 * Same sign-in as the delivery bridge (activated device key, or shared key + clientId).
 * Files: Storage pos_day_files/{clientId}/{date}.json.gz (shop users can read),
 *        pos_backups/{clientId}/{week}.gtctbk (super admin only; last 4 kept).
 */
const POS_DAY_SUMMARIES = "pos_day_summaries";
/** Per shop: version per business date of office entries (purchases, payments, receipts). */
const POS_OFFICE = "pos_office";
const OFFICE_DAYS = 30;
const POS_BACKUPS = "pos_backups";

async function posSyncClientId(req, claimed) {
  const want = String(claimed || "").trim();
  if (req.get("X-GTCT-DEVICE-ID")) {
    const device = await verifyRestaurantPosDevice(req.get("X-GTCT-DEVICE-ID"), req.get("X-GTCT-DEVICE-KEY"));
    if (!device) return { error: [401, "Unauthorized POS. Activate it again with a new code."] };
    if (want && want !== device.clientId) return { error: [403, "This POS is activated for a different shop."] };
    return { clientId: device.clientId };
  }
  const expected = String(restaurantBridgeSecret.value() || "").trim();
  const provided = String(req.get("X-GTCT-BRIDGE-SECRET") || "").trim();
  if (!expected || provided !== expected) return { error: [401, "Unauthorized."] };
  if (!want || !/^[A-Za-z0-9_-]{1,80}$/.test(want)) return { error: [400, "clientId is required."] };
  return { clientId: want };
}

/** QR menu copy from the POS: keep only the fields a customer may see, with size limits. */
function cleanPosMenu(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.items) || !Array.isArray(raw.cats)) return null;
  const str = (v, n) => String(v == null ? "" : v).slice(0, n);
  const cents = (v) => Math.max(0, Math.min(1e9, Math.round(Number(v) || 0)));
  const cats = raw.cats.slice(0, 200).map((c) => {
    const out = { id: str(c.id, 80), n: str(c.n, 80) };
    // Sub-categories (optional, POS 0.1.52+): [{ id, n }] in the POS order.
    if (Array.isArray(c.s) && c.s.length) {
      const subs = c.s.slice(0, 60).map((x) => ({ id: str(x?.id, 80), n: str(x?.n, 80) })).filter((x) => x.id && x.n);
      if (subs.length) out.s = subs;
    }
    return out;
  }).filter((c) => c.id);
  const catIds = new Set(cats.map((c) => c.id));
  const items = raw.items.slice(0, 3000).filter((i) => i && catIds.has(str(i.c, 80))).map((i) => {
    const out = { id: str(i.id, 80), c: str(i.c, 80), n: str(i.n, 120), p: cents(i.p) };
    if (i.k) out.k = str(i.k, 30);
    if (i.sc) out.sc = str(i.sc, 80);
    if (i.so) out.so = 1;
    if (Array.isArray(i.s) && i.s.length) {
      out.s = i.s.slice(0, 30).map((v) => ({ id: str(v.id, 80), n: str(v.n, 60), p: cents(v.p), ...(v.so ? { so: 1 } : {}) }));
    }
    return out;
  }).filter((i) => i.id && i.n);
  const decimals = [0, 2, 3].includes(Number(raw.decimals)) ? Number(raw.decimals) : 3;
  return { v: 1, decimals, cats, items };
}

exports.restaurantPosCloudSync = onRequest(
  { region: "asia-south1", timeoutSeconds: 300, memory: "512MiB" },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "POST only" });
      return;
    }
    const action = String(req.query.action || "");
    const bucket = admin.storage().bucket();
    try {
      if (action === "day") {
        const body = req.body || {};
        const auth = await posSyncClientId(req, body.clientId);
        if (auth.error) { res.status(auth.error[0]).json({ error: auth.error[1] }); return; }
        const clientId = auth.clientId;
        const date = String(body.businessDate || "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { res.status(400).json({ error: "businessDate is required." }); return; }
        const summary = body.summary && typeof body.summary === "object" ? body.summary : null;
        if (!summary) { res.status(400).json({ error: "summary is required." }); return; }
        const gz = Buffer.from(String(body.file || ""), "base64");
        if (!gz.length || gz.length > 20 * 1024 * 1024) { res.status(400).json({ error: "Day file is missing or too big." }); return; }
        const sha = crypto.createHash("sha256").update(gz).digest("hex");
        if (body.sha256 && body.sha256 !== sha) { res.status(400).json({ error: "Day file was damaged on the way. It will be sent again." }); return; }
        const filePath = `pos_day_files/${clientId}/${date}.json.gz`;
        await bucket.file(filePath).save(gz, {
          resumable: false,
          contentType: "application/gzip",
          metadata: { metadata: { clientId, businessDate: date, sha256: sha } },
        });
        await db.collection(POS_DAY_SUMMARIES).doc(`${clientId}_${date}`).set({
          clientId,
          businessDate: date,
          summary,
          filePath,
          fileBytes: gz.length,
          sha256: sha,
          receivedAt: Date.now(),
          sendCount: admin.firestore.FieldValue.increment(1),
        }, { merge: true });
        res.status(200).json({ ok: true, filePath });
        return;
      }

      /* QR menu: light menu copy from the POS (names, codes, sizes, prices, sold out only).
       *   ?action=menu  JSON { clientId, hash, menu: { v, decimals, cats[], items[] } }
       * Sent by the POS only when its menu changed. Saved for the office screens, and copied
       * into the shop's public menu (public_menus/{slug}) when the office has set a link. */
      if (action === "menu") {
        const body = req.body || {};
        const auth = await posSyncClientId(req, body.clientId);
        if (auth.error) { res.status(auth.error[0]).json({ error: auth.error[1] }); return; }
        const clientId = auth.clientId;
        const menu = cleanPosMenu(body.menu);
        if (!menu) { res.status(400).json({ error: "menu is required." }); return; }
        const hash = String(body.hash || "").slice(0, 64);
        const ref = db.collection("pos_menus").doc(clientId);
        const prev = await ref.get();
        if (prev.exists && hash && prev.data()?.hash === hash) { res.status(200).json({ ok: true, same: true }); return; }
        const now = Date.now();
        await ref.set({ clientId, hash, menu, receivedAt: now });
        const settings = await db.collection("menu_settings").doc(clientId).get();
        const slug = settings.exists ? String(settings.data()?.slug || "") : "";
        if (slug) {
          await db.collection("public_menus").doc(slug).set({ clientId, menu, menuAt: now }, { merge: true });
        }
        res.status(200).json({ ok: true, items: menu.items.length });
        return;
      }

      /* Office entries back to the POS (payout completions, payments the office recorded).
       *   ?action=office-pull  JSON { clientId, seen: { "YYYY-MM-DD": version } }
       * Only days the office has checked and sent (restaurantPosOfficeSendDay) come back.
       * Reads 1 doc when nothing new; otherwise only those days (max 10 per call) of the
       * last 30 days. Names and IDs only: no phone numbers or addresses. */
      if (action === "office-pull") {
        const body = req.body || {};
        const auth = await posSyncClientId(req, body.clientId);
        if (auth.error) { res.status(auth.error[0]).json({ error: auth.error[1] }); return; }
        const clientId = auth.clientId;
        const seen = body.seen && typeof body.seen === "object" ? body.seen : {};
        const from = new Date(Date.now() - OFFICE_DAYS * 86400000).toISOString().slice(0, 10);
        const snap = await db.collection(POS_OFFICE).doc(clientId).get();
        const versions = snap.exists ? snap.data()?.d || {} : {};
        // Supplier dues / staff balances (Pay out): only when the office's list changed since the POS's copy.
        const duesVersion = Number(snap.exists ? snap.data()?.duesVersion || 0 : 0);
        const duesOut = duesVersion && duesVersion !== Number(body.seenDues || 0) && snap.data()?.dues
          ? { version: duesVersion, ...snap.data().dues } : null;
        const changed = Object.keys(versions)
          .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= from && Number(seen[d]) !== Number(versions[d]))
          .sort()
          .slice(0, 10);
        const entries = [];
        const transfers = [];
        if (changed.length) {
          // By business date (office entries) and by POS date (posted from the POS: cash can
          // carry the office's open shift date). "day" = the POS day each entry belongs to.
          const both = (coll) => Promise.all([
            db.collection(coll).where("clientId", "==", clientId).where("businessDate", "in", changed).get(),
            db.collection(coll).where("clientId", "==", clientId).where("posDate", "in", changed).get(),
          ]).then(([a, b]) => {
            const seen = new Map();
            for (const d of [...a.docs, ...b.docs]) seen.set(d.id, d);
            return { docs: [...seen.values()] };
          });
          const [buy, pay, moves] = await Promise.all([both("purchases"), both("payment_receipts"),
            db.collection("internal_transfers").where("clientId", "==", clientId).where("posDate", "in", changed).get()]);
          const dayOf = (v) => (v.posRef && changed.includes(v.posDate) ? v.posDate : v.businessDate);
          for (const d of moves.docs) {
            const v = d.data() || {};
            if (String(v.posRef || "").startsWith("TR:") && v.status !== "VOID" && v.status !== "DELETED") transfers.push({ posRef: String(v.posRef), day: v.posDate });
          }
          const short = (v, n) => String(v || "").slice(0, n);
          for (const d of buy.docs) {
            const v = d.data() || {};
            entries.push({ id: `P:${d.id}`, day: dayOf(v), entryType: v.entryType === "purchase" ? "purchase" : "expense", category: short(v.category, 40),
              partyId: short(v.partyId, 80), partyName: short(v.vendorName, 120), amount: Number(v.amount) || 0, mode: short(v.paymentMode, 20),
              bankAccountId: short(v.bankAccountId, 80), bankName: short(v.bankAccountName, 80), businessDate: v.businessDate,
              posRef: short(v.posRef, 160), posPayoutId: short(v.posPayoutId, 120), billNo: short(v.billNo, 60),
              note: short(v.receiptNote, 200), status: short(v.status || "POSTED", 20) });
          }
          for (const d of pay.docs) {
            const v = d.data() || {};
            entries.push({ id: `R:${d.id}`, day: dayOf(v), entryType: v.entryType === "receipt" ? "receipt" : "payment", category: short(v.category, 40),
              partyId: short(v.partyId, 80), partyName: short(v.partyName, 120), amount: Number(v.amount) || 0, mode: short(v.paymentMode, 20),
              bankAccountId: short(v.bankAccountId, 80), bankName: short(v.bankAccountName, 80), businessDate: v.businessDate,
              posRef: short(v.posRef, 160), posPayoutId: short(v.posPayoutId, 120), billNo: short(v.billNo, 60),
              note: short(v.note, 200), status: short(v.status || "POSTED", 20) });
          }
        }
        // Which POS bank each Analytics bank is linked to (links made on the Z-Report card).
        const bankIds = [...new Set(entries.map((e) => e.bankAccountId).filter(Boolean))];
        const posBank = {};
        for (let i = 0; i < bankIds.length; i += 30) {
          const links = await db.collection("pos_party_links").where("clientId", "==", clientId)
            .where("partyId", "in", bankIds.slice(i, i + 30)).get();
          for (const l of links.docs) {
            const key = String(l.data()?.posCustomerId || "");
            if (key.startsWith("bank:")) posBank[l.data().partyId] = key.slice(5);
          }
        }
        for (const e of entries) e.posBankAccountId = posBank[e.bankAccountId] || "";
        // Money count alerts the office sent to the shop admin (open ones only; usually none = 1 read).
        const alertSnap = await db.collection("pos_count_reviews").where("clientId", "==", clientId).where("alertOpen", "==", true).get();
        const alerts = alertSnap.docs.map((x) => {
          const v = x.data() || {};
          return {
            shiftId: String(v.shiftId || ""), businessDate: String(v.businessDate || ""), status: String(v.status || ""),
            lines: (Array.isArray(v.alert?.lines) ? v.alert.lines : []).slice(0, 20).map((l) => String(l).slice(0, 160)),
            thread: (Array.isArray(v.thread) ? v.thread : []).slice(-30).map((t) => ({
              from: t.from === "SHOP" ? "SHOP" : "OFFICE", text: String(t.text || "").slice(0, 500), at: Number(t.at) || 0, byName: String(t.byName || "").slice(0, 80) })),
          };
        });
        const dates = {};
        for (const d of changed) dates[d] = Number(versions[d]) || 0;
        res.status(200).json({ ok: true, from, dates, entries, transfers, alerts, ...(duesOut ? { dues: duesOut } : {}),
          more: Object.keys(versions).filter((d) => d >= from && Number(seen[d]) !== Number(versions[d])).length > changed.length });
        return;
      }

      /* Shop admin answers a money count alert from the office.
       *   ?action=count-reply  JSON { clientId, shiftId, text, byName } */
      if (action === "count-reply") {
        const body = req.body || {};
        const auth = await posSyncClientId(req, body.clientId);
        if (auth.error) { res.status(auth.error[0]).json({ error: auth.error[1] }); return; }
        const text = String(body.text || "").trim().slice(0, 500);
        const shiftId = String(body.shiftId || "");
        if (!text || !/^[A-Za-z0-9_-]{4,80}$/.test(shiftId)) { res.status(400).json({ error: "Write your answer first." }); return; }
        const ref = db.collection("pos_count_reviews").doc(`${auth.clientId}_${shiftId}`);
        const snap = await ref.get();
        if (!snap.exists || snap.data()?.clientId !== auth.clientId) { res.status(404).json({ error: "This alert is no longer open." }); return; }
        if (snap.data()?.alertOpen !== true) { res.status(409).json({ error: "The office has closed this alert." }); return; }
        await ref.update({
          status: "ANSWERED",
          thread: admin.firestore.FieldValue.arrayUnion({ from: "SHOP", text, at: Date.now(), byName: `${String(body.byName || "").trim().slice(0, 60) || "Shop admin"} (POS)` }),
          updatedAt: Date.now(),
        });
        res.status(200).json({ ok: true });
        return;
      }

      if (action === "backup-part") {
        const auth = await posSyncClientId(req, req.query.clientId);
        if (auth.error) { res.status(auth.error[0]).json({ error: auth.error[1] }); return; }
        const week = String(req.query.week || "");
        const part = Number(req.query.part);
        if (!/^\d{4}-W\d{2}$/.test(week) || !Number.isInteger(part) || part < 0 || part > 1023) {
          res.status(400).json({ error: "Bad backup part." });
          return;
        }
        const data = req.rawBody;
        if (!data || !data.length || data.length > 9 * 1024 * 1024) { res.status(400).json({ error: "Backup part is missing or too big." }); return; }
        await bucket.file(`pos_backups/${auth.clientId}/${week}.part${String(part).padStart(2, "0")}`)
          .save(data, { resumable: false, contentType: "application/octet-stream" });
        res.status(200).json({ ok: true });
        return;
      }

      /* Documents inbox from the POS (bills / statements scanned at the shop).
       *   ?action=doc-page    binary page, query clientId / docId / page / type
       *   ?action=doc-create  JSON { clientId, docId, type, note, createdByName, pages:[{name, contentType, size}] }
       *   ?action=doc-list    JSON { clientId } → this shop's documents of the last 2 months
       *   ?action=doc-reply   JSON { clientId, docId, text } → answer to the office's question
       * Stored exactly like documents sent from Analytics (client_documents + client_docs/…). */
      if (action === "doc-page") {
        const auth = await posSyncClientId(req, req.query.clientId);
        if (auth.error) { res.status(auth.error[0]).json({ error: auth.error[1] }); return; }
        const docId = String(req.query.docId || "");
        const page = Number(req.query.page);
        const type = String(req.query.type || "");
        if (!/^pos_[A-Za-z0-9_-]{6,60}$/.test(docId) || !Number.isInteger(page) || page < 1 || page > 20
          || !(/^image\/(jpeg|png|webp|heic|heif)$/.test(type) || type === "application/pdf")) {
          res.status(400).json({ error: "Bad document page." });
          return;
        }
        const data = req.rawBody;
        if (!data || !data.length || data.length > 10 * 1024 * 1024) { res.status(400).json({ error: "Page is missing or larger than 10 MB." }); return; }
        const ext = type === "application/pdf" ? "pdf" : "jpg";
        await bucket.file(`client_docs/${auth.clientId}/${auth.clientId}_${docId}/${String(page).padStart(2, "0")}.${ext}`)
          .save(data, { resumable: false, contentType: type });
        res.status(200).json({ ok: true });
        return;
      }

      if (action === "doc-create") {
        const body = req.body || {};
        const auth = await posSyncClientId(req, body.clientId);
        if (auth.error) { res.status(auth.error[0]).json({ error: auth.error[1] }); return; }
        const clientId = auth.clientId;
        const docId = String(body.docId || "");
        const type = String(body.type || "");
        const pages = Array.isArray(body.pages) ? body.pages.slice(0, 21) : [];
        if (!/^pos_[A-Za-z0-9_-]{6,60}$/.test(docId) || !["PURCHASE", "EXPENSE", "BANK", "SALARY", "OTHER"].includes(type)
          || !pages.length || pages.length > 20) {
          res.status(400).json({ error: "Bad document." });
          return;
        }
        const id = `${clientId}_${docId}`;
        const ref = db.collection("client_documents").doc(id);
        if ((await ref.get()).exists) { res.status(200).json({ ok: true, id, already: true }); return; }
        const stored = [];
        for (let i = 0; i < pages.length; i += 1) {
          const ct = String(pages[i]?.contentType || "");
          const ext = ct === "application/pdf" ? "pdf" : "jpg";
          const path = `client_docs/${clientId}/${id}/${String(i + 1).padStart(2, "0")}.${ext}`;
          const [exists] = await bucket.file(path).exists();
          if (!exists) { res.status(409).json({ error: `Page ${i + 1} has not arrived yet.` }); return; }
          stored.push({ path, contentType: ct === "application/pdf" ? "application/pdf" : "image/jpeg",
            size: Number(pages[i]?.size) || 0, name: String(pages[i]?.name || "").slice(0, 120) });
        }
        const client = await db.collection("clients").doc(clientId).get();
        const now = Date.now();
        const d = new Date(now);
        await ref.set({
          clientId,
          clientName: client.exists ? String(client.data()?.name || "") : "",
          type,
          note: String(body.note || "").trim().slice(0, 500),
          pages: stored,
          status: "WAITING",
          createdBy: `pos:${req.get("X-GTCT-DEVICE-ID") || "shared"}`,
          createdByName: `${String(body.createdByName || "").trim().slice(0, 80) || "POS"} (POS)`,
          createdAt: now,
          createdMonth: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
          updatedAt: now,
          source: "pos",
          posDocId: docId,
        });
        res.status(200).json({ ok: true, id });
        return;
      }

      if (action === "doc-list") {
        const body = req.body || {};
        const auth = await posSyncClientId(req, body.clientId);
        if (auth.error) { res.status(auth.error[0]).json({ error: auth.error[1] }); return; }
        const d = new Date();
        const months = [0, 1].map((k) => {
          const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - k, 1));
          return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}`;
        });
        const snap = await db.collection("client_documents")
          .where("clientId", "==", auth.clientId).where("createdMonth", "in", months).get();
        const docs = snap.docs.map((x) => {
          const v = x.data() || {};
          return {
            id: x.id, posDocId: v.posDocId || "", type: v.type, note: v.note || "", status: v.status,
            pages: Array.isArray(v.pages) ? v.pages.length : 0, createdAt: v.createdAt || 0, createdByName: v.createdByName || "",
            question: v.query?.text || "", reply: v.reply?.text || "",
            doneAmount: v.done?.amount ?? null, doneBy: v.done?.byName || "",
          };
        }).sort((a, b) => b.createdAt - a.createdAt);
        res.status(200).json({ ok: true, docs });
        return;
      }

      if (action === "doc-reply") {
        const body = req.body || {};
        const auth = await posSyncClientId(req, body.clientId);
        if (auth.error) { res.status(auth.error[0]).json({ error: auth.error[1] }); return; }
        const text = String(body.text || "").trim().slice(0, 500);
        const ref = db.collection("client_documents").doc(String(body.docId || ""));
        if (!text || !/^[A-Za-z0-9_-]{6,160}$/.test(String(body.docId || ""))) { res.status(400).json({ error: "Answer is empty." }); return; }
        const snap = await ref.get();
        if (!snap.exists || snap.data()?.clientId !== auth.clientId) { res.status(404).json({ error: "Document not found." }); return; }
        if (snap.data()?.status !== "QUERY") { res.status(409).json({ error: "The office has no open question on this document." }); return; }
        await ref.update({ status: "WAITING", reply: { text, at: Date.now() }, updatedAt: Date.now() });
        res.status(200).json({ ok: true });
        return;
      }

      if (action === "backup-done") {
        const body = req.body || {};
        const auth = await posSyncClientId(req, body.clientId);
        if (auth.error) { res.status(auth.error[0]).json({ error: auth.error[1] }); return; }
        const clientId = auth.clientId;
        const week = String(body.week || "");
        const parts = Number(body.parts);
        if (!/^\d{4}-W\d{2}$/.test(week) || !Number.isInteger(parts) || parts < 1 || parts > 1024) {
          res.status(400).json({ error: "Bad backup." });
          return;
        }
        const prefix = `pos_backups/${clientId}/`;
        const files = [];
        for (let i = 0; i < parts; i++) files.push(bucket.file(`${prefix}${week}.part${String(i).padStart(2, "0")}`));
        const target = bucket.file(`${prefix}${week}.gtctbk`);
        // Combine takes at most 32 parts at a time.
        let current = files;
        let round = 0;
        while (current.length > 32) {
          const next = [];
          for (let i = 0; i < current.length; i += 32) {
            const f = bucket.file(`${prefix}${week}.r${round}-${i}`);
            await bucket.combine(current.slice(i, i + 32), f);
            next.push(f);
          }
          current = next;
          round += 1;
        }
        if (current.length === 1) await current[0].copy(target);
        else await bucket.combine(current, target);
        const [meta] = await target.getMetadata();
        if (body.bytes && Number(meta.size) !== Number(body.bytes)) {
          res.status(400).json({ error: "Backup size does not match. It will be sent again." });
          return;
        }
        const [left] = await bucket.getFiles({ prefix: `${prefix}${week}.` });
        await Promise.all(left.filter((f) => !f.name.endsWith(".gtctbk")).map((f) => f.delete().catch(() => {})));
        await db.collection(POS_BACKUPS).doc(`${clientId}_${week}`).set({
          clientId, week, path: target.name, bytes: Number(meta.size), sha256: String(body.sha256 || ""),
          keyId: String(body.keyId || ""), receivedAt: Date.now(),
        });
        // Keep the last 4 weekly backups for this shop.
        const [all] = await bucket.getFiles({ prefix });
        const full = all.filter((f) => f.name.endsWith(".gtctbk")).sort((a, b) => b.name.localeCompare(a.name));
        for (const old of full.slice(4)) {
          await old.delete().catch(() => {});
          const oldWeek = old.name.slice(prefix.length).replace(/\.gtctbk$/, "");
          await db.collection(POS_BACKUPS).doc(`${clientId}_${oldWeek}`).delete().catch(() => {});
        }
        res.status(200).json({ ok: true, path: target.name });
        return;
      }

      res.status(400).json({ error: "Unknown action." });
    } catch (err) {
      console.error("restaurantPosCloudSync failed", action, err);
      res.status(500).json({ error: "Cloud could not save it. It will be sent again." });
    }
  }
);
