/**
 * Remember where the rider was (Bills/Shop, tab) across refresh.
 * Scoped per delivery boy so shared devices don't mix sessions.
 */

const KEY_PREFIX = "gtct.delivery.nav.v1.";

function storageKey(deliveryBoyId) {
  const id = String(deliveryBoyId || "").trim();
  return `${KEY_PREFIX}${id || "anon"}`;
}

export function readDeliveryNav(deliveryBoyId) {
  try {
    const raw = localStorage.getItem(storageKey(deliveryBoyId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function writeDeliveryNav(deliveryBoyId, patch) {
  if (!deliveryBoyId) return;
  try {
    const next = {
      ...readDeliveryNav(deliveryBoyId),
      ...(patch && typeof patch === "object" ? patch : {}),
      updatedAtMs: Date.now(),
    };
    localStorage.setItem(storageKey(deliveryBoyId), JSON.stringify(next));
  } catch {
    // Private mode / quota — ignore.
  }
}
