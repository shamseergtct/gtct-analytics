import {
  collection, deleteDoc, doc, getCountFromServer, getDocs, query, setDoc, updateDoc, where,
} from "firebase/firestore";
import { deleteObject, getDownloadURL, ref as storageRef, uploadBytes } from "firebase/storage";
import { db, storage } from "../firebase";

/**
 * Documents inbox: clients send bills / statements (camera scan or file); the
 * office (shop admin) enters them in Purchases & Expenses and marks them done.
 * Firestore: client_documents · Storage: client_docs/{clientId}/{docId}/{n}.jpg|pdf
 */
export const DOC_TYPES = [
  { value: "PURCHASE", label: "Purchase bill" },
  { value: "EXPENSE", label: "Expense" },
  { value: "BANK", label: "Bank statement" },
  { value: "SALARY", label: "Salary" },
  { value: "OTHER", label: "Other" },
];
export const docTypeLabel = (v) => DOC_TYPES.find((t) => t.value === v)?.label || "Document";
export const OPEN_STATUSES = ["WAITING", "QUERY"];
export const STATUS_LABEL = { WAITING: "Waiting", QUERY: "Question", ENTERED: "Entered", NOT_NEEDED: "Not needed" };
export const isOfficeRole = (role) => role === "shop_admin" || role === "super_admin";

const monthKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
export function lastMonths(n = 2) {
  const out = [];
  const d = new Date();
  for (let i = 0; i < n; i += 1) {
    out.push(monthKey(new Date(d.getFullYear(), d.getMonth() - i, 1)));
  }
  return out;
}

/** Photo → JPEG, long side ≤ 1800 px (about 200–400 KB). PDFs and small files pass through. */
export async function shrinkImage(file) {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.75));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

/** Upload the pages, then create the document (WAITING). */
export async function sendClientDocument({ clientId, clientName, type, note, files, user, userName, onProgress, docId = "" }) {
  if (!files.length) throw new Error("Add at least one page or file.");
  if (files.length > 20) throw new Error("Up to 20 pages per document.");
  // docId: a chosen id (Shop page uses "<clientId>_<id>", like documents sent by the POS).
  const ref = docId ? doc(db, "client_documents", docId) : doc(collection(db, "client_documents"));
  const pages = [];
  for (let i = 0; i < files.length; i += 1) {
    onProgress?.(i + 1, files.length);
    const f = await shrinkImage(files[i]);
    if (f.size > 10 * 1024 * 1024) throw new Error(`${files[i].name} is larger than 10 MB.`);
    const isPdf = f.type === "application/pdf";
    const path = `client_docs/${clientId}/${ref.id}/${String(i + 1).padStart(2, "0")}${isPdf ? ".pdf" : ".jpg"}`;
    await uploadBytes(storageRef(storage, path), f, { contentType: isPdf ? "application/pdf" : f.type || "image/jpeg" });
    pages.push({ path, contentType: isPdf ? "application/pdf" : f.type || "image/jpeg", size: f.size, name: files[i].name || "" });
  }
  const now = Date.now();
  await setDoc(ref, {
    clientId, clientName: clientName || "", type, note: String(note || "").trim().slice(0, 500),
    pages, status: "WAITING", createdBy: user.uid, createdByName: userName || "",
    createdAt: now, createdMonth: monthKey(new Date(now)), updatedAt: now,
  });
  return ref.id;
}

export async function pageUrl(path) {
  return getDownloadURL(storageRef(storage, path));
}

/** Open documents (waiting / question) of one shop. */
export async function listOpenDocs(clientId) {
  const snap = await getDocs(query(collection(db, "client_documents"),
    where("clientId", "==", clientId), where("status", "in", OPEN_STATUSES)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** Every document of one shop sent in the given months. */
export async function listShopDocs(clientId, months = lastMonths(2)) {
  const snap = await getDocs(query(collection(db, "client_documents"),
    where("clientId", "==", clientId), where("createdMonth", "in", months)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** Open documents of all the given shops (super admin: one query for all shops). */
export async function listOpenDocsAllShops(clientIds, superAdmin) {
  if (superAdmin) {
    const snap = await getDocs(query(collection(db, "client_documents"), where("status", "in", OPEN_STATUSES)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }
  const lists = await Promise.all(clientIds.map((id) => listOpenDocs(id).catch(() => [])));
  return lists.flat();
}

export async function countWaiting(clientId) {
  const snap = await getCountFromServer(query(collection(db, "client_documents"),
    where("clientId", "==", clientId), where("status", "==", "WAITING")));
  return snap.data().count;
}

export async function askQuestion(docId, text, user, userName) {
  await updateDoc(doc(db, "client_documents", docId), {
    status: "QUERY", query: { text: String(text || "").trim().slice(0, 500), by: user.uid, byName: userName || "", at: Date.now() },
    updatedAt: Date.now(),
  });
}

export async function replyQuestion(docId, text) {
  await updateDoc(doc(db, "client_documents", docId), {
    status: "WAITING", reply: { text: String(text || "").trim().slice(0, 500), at: Date.now() }, updatedAt: Date.now(),
  });
}

export async function markDoc(docId, status, user, userName, extra = {}) {
  await updateDoc(doc(db, "client_documents", docId), {
    status, done: { by: user.uid, byName: userName || "", at: Date.now(), ...extra }, updatedAt: Date.now(),
  });
}

/** Client takes back a document that is still waiting (files and record). */
export async function deleteWaitingDoc(d) {
  await deleteDoc(doc(db, "client_documents", d.id));
  await Promise.all((d.pages || []).map((p) => deleteObject(storageRef(storage, p.path)).catch(() => null)));
}
