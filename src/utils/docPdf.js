import { docTypeLabel } from "./clientDocs.js";

/** Image URL → { dataUrl, w, h } (JPEG for the PDF). */
async function loadImage(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Could not download a page.");
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext("2d").drawImage(bmp, 0, 0);
  return { dataUrl: canvas.toDataURL("image/jpeg", 0.85), w: bmp.width, h: bmp.height };
}

/**
 * Join the photo pages of a document into one PDF (A4, each page fitted) and
 * download it. PDF pages sent as PDF stay separate files (opened on their own).
 */
export async function downloadDocPdf(d, urls) {
  const pages = (d.pages || []).map((p, i) => ({ ...p, url: urls[i] })).filter((p) => p.url && p.contentType !== "application/pdf");
  if (!pages.length) throw new Error("This document has no photo pages.");
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "pt", format: "a4", compress: true });
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const M = 18;
  for (let i = 0; i < pages.length; i += 1) {
    const img = await loadImage(pages[i].url);
    if (i > 0) pdf.addPage("a4", "portrait");
    const k = Math.min((W - 2 * M) / img.w, (H - 2 * M) / img.h);
    const w = img.w * k;
    const h = img.h * k;
    pdf.addImage(img.dataUrl, "JPEG", (W - w) / 2, (H - h) / 2, w, h, undefined, "MEDIUM");
  }
  const day = d.createdAt ? new Date(d.createdAt).toISOString().slice(0, 10) : "";
  const name = [d.clientName, docTypeLabel(d.type), day].filter(Boolean).join(" - ").replace(/[\\/:*?"<>|]+/g, " ").trim() || "document";
  pdf.save(`${name}.pdf`);
}
