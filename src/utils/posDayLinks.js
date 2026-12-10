import { doc, setDoc } from "firebase/firestore";
import { db } from "../firebase";

export function posMoney(cents, decimals) {
  return Number(cents || 0) / 10 ** Number(decimals ?? 3);
}

/** After the Z-report is saved: remember which party / bank each POS line was. */
export async function rememberPosLinks(clientId, { cash = [], bank = [], credit = [] }) {
  const writes = [];
  const save = (posCustomerId, partyId, partyName) => {
    if (!posCustomerId || !partyId) return;
    writes.push(setDoc(doc(db, "pos_party_links", `${clientId}_${posCustomerId}`), {
      clientId, posCustomerId, partyId, partyName: partyName || "", updatedAt: Date.now(),
    }, { merge: true }));
  };
  for (const e of cash) if (e.posKey) save(e.posKey, e.partyId, e.partyName);
  for (const e of credit) if (e.posCustomerId) save(e.posCustomerId, e.partyId, e.partyName);
  for (const e of bank) if (e.posAccountId) save(`bank:${e.posAccountId}`, e.bankAccountId, e.bankAccountName);
  try {
    await Promise.all(writes);
  } catch (err) {
    console.warn("Could not remember POS links", err);
  }
}

