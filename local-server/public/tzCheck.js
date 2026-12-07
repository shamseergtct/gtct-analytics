/** Shop time zone vs this PC's clock (reports and shift dates use the shop's). */
export function pcTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

/** Minutes ahead of UTC right now in an IANA zone (null if unknown). */
export function zoneOffsetMinutes(zone) {
  try {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(now);
    const g = (t) => Number(parts.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"));
    return Math.round((asUtc - Math.floor(now.getTime() / 60000) * 60000) / 60000);
  } catch {
    return null;
  }
}

function offsetLabel(min) {
  if (min == null) return "";
  const sign = min < 0 ? "-" : "+";
  const a = Math.abs(min);
  return `UTC${sign}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}

/**
 * null when the shop zone matches this PC's clock; otherwise a short message.
 * Zones with the same current offset (Asia/Riyadh vs Asia/Bahrain) count as matching.
 */
export function timeZoneMismatch(shopZone) {
  const pc = pcTimeZone();
  const zone = String(shopZone || "UTC");
  if (!pc) return null;
  const a = zoneOffsetMinutes(zone);
  const b = zoneOffsetMinutes(pc);
  if (a == null || b == null || a === b) return null;
  return {
    shopZone: zone,
    pcZone: pc,
    text: `POS time zone is ${zone} (${offsetLabel(a)}) but this PC is ${pc} (${offsetLabel(b)}). Report hours and shift dates are off by ${Math.abs(b - a) / 60} hour(s).`,
  };
}

/** Common zones first, then every zone this browser knows. */
export function timeZoneList(current) {
  const top = ["Asia/Bahrain", "Asia/Riyadh", "Asia/Qatar", "Asia/Kuwait", "Asia/Dubai", "Asia/Muscat", "Asia/Kolkata", "Asia/Karachi", "Asia/Dhaka", "Asia/Manila", "Africa/Cairo", "Europe/London", "UTC"];
  let all = [];
  try {
    all = Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : [];
  } catch {
    all = [];
  }
  const out = [...top];
  if (current && !out.includes(current)) out.unshift(current);
  const pc = pcTimeZone();
  if (pc && !out.includes(pc)) out.unshift(pc);
  return { top: out, rest: all.filter((z) => !out.includes(z)) };
}
