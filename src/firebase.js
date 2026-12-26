// src/firebase.js
import { initializeApp, getApps, getApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";
import { getFunctions } from "firebase/functions";
import { getStorage } from "firebase/storage";

export const firebaseConfig = {
  apiKey: "AIzaSyBrNIsJihV5XxsCx6VSUg2_SPpgqLK4QjE",
  authDomain: "gtct-global-analytics.firebaseapp.com",
  projectId: "gtct-global-analytics",
  storageBucket: "gtct-global-analytics.firebasestorage.app",
  messagingSenderId: "311665553348",
  appId: "1:311665553348:web:ffcd2bcf8ae36bf0477e91",
};

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);
export const functions = getFunctions(app, "asia-south1");

// Local testing only: VITE_FIREBASE_EMULATOR=1 (never set on Vercel) points the app at the
// Firebase emulators on this computer, so no live data is read or written.
if (import.meta.env.VITE_FIREBASE_EMULATOR === "1") {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  console.warn("Firebase emulators in use (local test data only).");
}


// ✅ Debug check (see browser console)
console.log("🔥 Firebase Project:", app.options.projectId);
