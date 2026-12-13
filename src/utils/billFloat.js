/**
 * The client document open in the floating bill window. It stays open on every
 * page (Purchases, Payments & Receipts, …) until closed. Kept per browser tab.
 */
const KEY = "gtct.openBill";
const EVT = "gtct-open-bill";

export function getOpenBill() {
  try {
    return sessionStorage.getItem(KEY) || "";
  } catch {
    return "";
  }
}

export function openBill(docId) {
  try {
    sessionStorage.setItem(KEY, String(docId || ""));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(EVT));
}

export function closeBill() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(EVT));
}

/** Re-read the open document (e.g. after it was marked entered). */
export function refreshBill() {
  window.dispatchEvent(new Event(EVT));
}

export function onBillChange(fn) {
  window.addEventListener(EVT, fn);
  return () => window.removeEventListener(EVT, fn);
}
