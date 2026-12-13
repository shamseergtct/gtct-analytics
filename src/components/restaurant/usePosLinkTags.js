import { useEffect, useState } from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "../../firebase";

/**
 * Restaurant shops: which Analytics party / bank account each POS customer or
 * bank account is linked to (made in Z-Report → POS links). Read once.
 * Returns Map(analyticsId → ["C-00012 · S Jalal", …]).
 */
export function usePosLinkTags(clientId, enabled) {
  const [state, setState] = useState({ key: "", map: new Map() });
  useEffect(() => {
    if (!clientId || !enabled) return undefined;
    let alive = true;
    getDocs(query(collection(db, "pos_party_links"), where("clientId", "==", clientId)))
      .then((snap) => {
        const map = new Map();
        for (const d of snap.docs) {
          const l = d.data();
          if (!l.partyId || l.posCustomerId === "cash") continue;
          const label = l.posLabel || "linked";
          map.set(l.partyId, [...(map.get(l.partyId) || []), label]);
        }
        if (alive) setState({ key: clientId, map });
      })
      .catch(() => {
        if (alive) setState({ key: clientId, map: new Map() });
      });
    return () => {
      alive = false;
    };
  }, [clientId, enabled]);
  return state.key === clientId ? state.map : new Map();
}
