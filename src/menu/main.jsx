import React from "react";
import ReactDOM from "react-dom/client";
import { initializeApp } from "firebase/app";
import { doc, getDoc, getFirestore } from "firebase/firestore/lite";
import { firebaseConfig } from "../firebaseConfig.js";
import MenuApp from "./MenuApp.jsx";
import "./menu.css";

// gtctdaily.com/m/<CODE>; on a local dev server use /menu.html?m=<CODE>.
const fromPath = window.location.pathname.startsWith("/m/") ? window.location.pathname.split("/")[2] : "";
const slug = decodeURIComponent(fromPath || new URLSearchParams(window.location.search).get("m") || "").trim().toUpperCase();

async function loadMenu() {
  if (!/^[A-Z0-9-]{2,30}$/.test(slug)) return null;
  const db = getFirestore(initializeApp(firebaseConfig));
  try {
    const snap = await getDoc(doc(db, "public_menus", slug));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null; // not on, or no such menu
  }
}

ReactDOM.createRoot(document.getElementById("root")).render(<MenuApp slug={slug} load={loadMenu} />);
