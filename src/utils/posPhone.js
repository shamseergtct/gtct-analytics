/** Country dialling code for a shop, from its currency (used only to compare phone numbers). */
const DIAL_BY_CURRENCY = { BHD: "973", SAR: "966", AED: "971", OMR: "968", QAR: "974", KWD: "965", INR: "91" };

export function shopDialCode(currency) {
  return DIAL_BY_CURRENCY[String(currency || "").trim().toUpperCase()] || "";
}

/**
 * Phone in a comparable form: digits only, without a leading 00 and without the
 * shop's own country code. Two numbers match only when these are exactly equal.
 */
export function normPhone(raw, dial = "") {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (dial && d.startsWith(dial) && d.length > dial.length + 5) d = d.slice(dial.length);
  return d;
}
