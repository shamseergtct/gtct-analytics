/**
 * What each purchase / expense category means for the owner's profit report.
 * FIXED     — paid every month whatever the sales (rent, salary, bills).
 * VARIABLE  — goes up and down with sales (food stock, packing, daily wages, delivery commission).
 * NOT_COST  — not a cost of the month (assets: equipment, furniture).
 * Owner drawings and loan repayments are Payments (owner / partner party, LOAN), never expenses.
 * OTHER has no fixed meaning: the report shows it on its own line so the office can sort it out.
 */
export const COST_KIND = Object.freeze({ FIXED: "FIXED", VARIABLE: "VARIABLE", NOT_COST: "NOT_COST", UNSORTED: "UNSORTED" });

export const CATEGORY_COST_KIND = Object.freeze({
  RENT: COST_KIND.FIXED,
  SALARY: COST_KIND.FIXED,
  "UTILITY BILL": COST_KIND.FIXED,
  MAINTENANCE: COST_KIND.FIXED,
  COMMODITY: COST_KIND.VARIABLE,
  CONSUMABLES: COST_KIND.VARIABLE,
  WAGE: COST_KIND.VARIABLE,
  "DELIVERY COMMISSION": COST_KIND.VARIABLE,
  ASSET: COST_KIND.NOT_COST,
});

export const COST_KIND_LABEL = Object.freeze({
  FIXED: "Fixed costs",
  VARIABLE: "Costs that move with sales",
  NOT_COST: "Not a cost (assets)",
  UNSORTED: "Other (not sorted)",
});

export function costKindOf(category) {
  return CATEGORY_COST_KIND[String(category || "").trim().toUpperCase()] || COST_KIND.UNSORTED;
}
