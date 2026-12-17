/**
 * Central help copy for each app module.
 * Keep instructional text here instead of inline UI helper lines.
 */

export const HELP_MODULES = [
  {
    id: "sales",
    title: "Sales / Billing",
    path: "/sales",
    summary: "Barcode-first POS for retail, café, and wholesale layouts.",
    sections: [
      {
        title: "Retail POS basics",
        items: [
          "Scan a barcode or search by product code / name, then press Enter to add.",
          "Use ↑ / ↓ in search results and Enter to select a highlighted product.",
          "Rescanning a product increases quantity on an undescribed line.",
          "If a line has a description, rescanning the same product adds a new line.",
          "Each cart line supports description, quantity, and price edits.",
          "Qty − below 1 removes the line.",
        ],
      },
      {
        title: "Keyboard shortcuts",
        items: [
          "F2 — Focus search / barcode field",
          "F4 — Open customer panel",
          "F8 — Clear cart (when not typing in a field)",
          "F10 — Focus payment method",
          "F12 — Bill & Print",
        ],
      },
      {
        title: "Customer",
        items: [
          "Search customers by name, mobile number, or simple ID (C001, C002, …).",
          "Selecting a customer hides the list and shows editable details.",
          "Use Change to search again, or Walk-in for cash customers.",
          "New customers get an auto ID like C001 when billed.",
          "Credit payment opens the customer panel automatically.",
          "Walk-in is only for cash/bank sales with no named customer.",
        ],
      },
      {
        title: "Billing & print",
        items: [
          "Credit and Split / Partial are available at checkout.",
          "Full payment: choose Cash, a bank account, or Credit.",
          "Split / Partial: enter Cash, Bank, and/or Credit amounts that add up to the total.",
          "Any credit amount requires a customer (select from the list or enter details).",
          "Bill & Print saves the invoice, posts stock/accounting, then opens print.",
          "Finish Order saves without printing.",
          "Printer mode (A4 / Thermal) is under Order settings.",
          "If the browser blocks print, allow popups for this site.",
        ],
      },
    ],
  },
  {
    id: "inventory",
    title: "Inventory",
    path: "/inventory",
    summary: "Item entry, stock updates, and item audit for the active shop.",
    sections: [
      {
        title: "Item Entry",
        items: [
          "Create catalog items with code, name, cost, and selling price.",
          "Retail fields include barcode, reorder level, batch, and expiry.",
          "Add / edit items: paste from Excel or a CSV with Code, Name, Unit, Cost, Price, Opening stock. A known code updates that item, a new code adds one; blank cells keep what is there. Export to edit gives the same short sheet.",
          "Edit from the Inventory Items list at the bottom of each tab.",
        ],
      },
      {
        title: "Stock Update",
        items: [
          "Click or Select an item in the catalog list to add it to the update table.",
          "Adjust current stock, new stock, damaged qty, cost, and selling price.",
          "Save Stock Update posts movements and updates on-hand quantities.",
        ],
      },
      {
        title: "Item Audit",
        items: [
          "Click or Select an item to open its movement ledger.",
          "Filter by movement type and date range as needed.",
        ],
      },
    ],
  },
  {
    id: "z-report",
    title: "Z-Report",
    path: "/shift-close",
    summary: "Enter and edit shift Z-reports for cash reconciliation.",
    sections: [
      {
        title: "Z-report entry",
        items: [
          "Day Sales shows Sales module, External bills, and Z sales entry separately.",
          "Day totals card sums Net Sale (cash + bank), Credit Sale, and Gross Sale across Sales module + External + Z entry.",
          "Enter Cash, Bank, and Credit as multi-row breakdowns; Cash and Credit require a customer on each row.",
          "Z Cash Total is the sum of cash entries (same pattern as bank and credit).",
        ],
      },
      {
        title: "Closing cash",
        items: [
          "Enter Closing Cash Counted from the physical drawer count.",
          "Expected cash uses the Z cash total from your cash entries.",
          "Only one Z-report per business date — Terminal ID and Z-report number are not required.",
          "If a report already exists for the date, create is blocked — open Update Z-Report to change it.",
        ],
      },
    ],
  },
  {
    id: "purchases",
    title: "Purchases & Expenses",
    path: "/purchases",
    summary: "Record purchases and operating expenses against the open shift.",
    sections: [
      {
        title: "Entry tips",
        items: [
          "Business date follows the active shift unless unlocked for edits.",
          "Choose the correct entry type (purchase vs expense) and category.",
          "Cash tender modes require an open shift.",
        ],
      },
    ],
  },
  {
    id: "payments-receipts",
    title: "Payments & Receipts",
    path: "/payments-receipts",
    summary: "Record money in/out with parties and payment modes.",
    sections: [
      {
        title: "Entry tips",
        items: [
          "Use receipt for money received and payment for money paid out.",
          "Business date follows the active shift when locked.",
          "Select bank account when using bank payment modes.",
        ],
      },
    ],
  },
  {
    id: "internal-transfers",
    title: "Internal Transfers",
    path: "/internal-transfers",
    summary: "Move value between cash, bank, petti, and locker.",
    sections: [
      {
        title: "Entry tips",
        items: [
          "Pick the correct transfer type (for example Cash to Locker).",
          "Transfers are internal and do not count as sales or expenses.",
          "Business date follows the active shift when locked.",
        ],
      },
    ],
  },
  {
    id: "parties",
    title: "Parties",
    path: "/parties",
    summary: "Customers, suppliers, and other party master data.",
    sections: [
      {
        title: "Customer IDs",
        items: [
          "Customers can have a simple ID such as C001.",
          "IDs are auto-generated for new customers from Sales or Parties.",
          "Search parties by name, contact, address, or ID.",
        ],
      },
      {
        title: "Address & opening balance",
        items: [
          "Optional address fields: house/building, flat, road/post, block/pin, landmark.",
          "Opening balance posts a credit entry (to collect or to pay) used by ledgers, receivables/payables, and payment/receipt screens.",
        ],
      },
      {
        title: "Bulk tools",
        items: [
          "Export CSV downloads the active shop party list.",
          "Import CSV creates parties for the active shop only.",
        ],
      },
    ],
  },
  {
    id: "bank-accounts",
    title: "Bank Accounts",
    path: "/bank-accounts",
    summary: "Manage shop bank accounts used for bank tender modes.",
    sections: [
      {
        title: "Basics",
        items: [
          "Add account name, bank name, and account number.",
          "Inactive accounts are hidden from payment selectors.",
        ],
      },
    ],
  },
  {
    id: "external-sales",
    title: "External Sales / Sales Bill Entry",
    path: "/external-sales",
    summary:
      "Capture summarized bills from an external POS for monitoring — not a GTCT checkout.",
    sections: [
      {
        title: "Setup",
        items: [
          "Add billing terminals (Main POS, Counter 1, …) and activate only those in use.",
          "Use ↑ ↓ on Setup → Terminals to set left-to-right order on Bill Entry.",
          "Add delivery boys; deactivate instead of deleting so history stays intact.",
          "Each delivery boy has their own commission on/off and rate % (on delivery charge only).",
        ],
      },
      {
        title: "Bill entry",
        items: [
          "Each active terminal has its own entry form; business date is shared.",
          "Dine In / Pick Up: payment mode is Cash, a saved bank account, or Credit (Credit needs a customer).",
          "Delivery defaults to Delivery Boy Account (settle under Collect). You can also choose Cash, Bank, or Credit when the customer pays the shop.",
          "Only Delivery Boy Account bills add to the delivery boy's Collect payable.",
          "Delivery shows location, delivery boy, and delivery charge.",
          "After save, the form stays open for the next bill.",
          "Bill numbers are unique per shop + date + terminal.",
        ],
      },
      {
        title: "Collect from delivery boy",
        items: [
          "Summary shows Total Amount, Credit/Shop Paid, Commission, and Balance per delivery boy.",
          "Total = all delivery bills; Credit/Shop Paid = cash, bank, or credit already paid to the shop.",
          "Balance = boy-account bills − commission on all of that boy's delivery bills (including shop-paid) − amounts already collected.",
          "Record Pay by Cash and/or Bank against the remaining balance.",
        ],
      },
      {
        title: "Daily list",
        items: [
          "Business date is at the top; bill filters (terminal, sale type, payment mode, delivery boy, search) sit just above All Bills.",
          "Credit Report lists credit-tender bills separately from the full bill list.",
          "Today’s Bill Control: enter each terminal’s start/last bill number, Save range, then Find missing bills.",
          "Missing check uses whole-number bill sequences; voided bills count as missing.",
          "Void keeps the bill for history but removes it from totals.",
        ],
      },
    ],
  },
  {
    id: "transactions",
    title: "Transactions",
    path: "/transactions",
    summary: "Browse posted accounting transactions for the active shop.",
    sections: [
      {
        title: "Basics",
        items: [
          "Filter and review posted sales, purchases, receipts, and transfers.",
          "Sales invoices from POS create related transaction documents.",
        ],
      },
    ],
  },
  {
    id: "end-of-day",
    title: "End of Day",
    path: "/reports/end-of-day",
    summary: "Close the business day and review Daily Pulse totals.",
    sections: [
      {
        title: "Date & sales",
        items: [
          "When a shift is open and no date is in the URL, End of Day uses the shift business date.",
          "Daily Sales prefers Sales-module (POS) totals; Z-report fills gaps only when needed.",
          "Refresh recalculates the live preview from transactions and Z-reports.",
        ],
      },
      {
        title: "Closing",
        items: [
          "Close Day locks the daily report after validation.",
          "Re-opened days can be closed again after edits.",
        ],
      },
    ],
  },
  {
    id: "reports",
    title: "Reports",
    path: "/reports-hub",
    summary: "Reports Hub, Daily Pulse, range reports, and party reports.",
    sections: [
      {
        title: "Where to look",
        items: [
          "Reports Hub — quick KPIs and detailed ledgers (Sales, Cash, Bank, Locker, and more).",
          "Daily Pulse — day-level performance snapshot.",
          "Range Reports — multi-day transaction reports.",
          "Party Reports — party-centric statements.",
        ],
      },
      {
        title: "Sales Report",
        items: [
          "Open Detailed Ledgers → Sales Report.",
          "Lists POS sales by invoice with customer and payment tender (Cash / Bank / Credit).",
          "Split payments appear as separate tender lines for the same invoice.",
          "Use Invoice / Party / Daily / Weekly / Monthly view types to roll up totals.",
          "Filter by party and payment (Cash / Bank / Credit) when multiple values exist.",
          "Days with no POS sales may show Z-report net sales as a fallback.",
        ],
      },
    ],
  },
  {
    id: "shifts",
    title: "Shifts",
    path: "/dashboard",
    summary: "Open and close shifts from the global status bar.",
    sections: [
      {
        title: "Open / close",
        items: [
          "Open New Shift with a business date before POS billing.",
          "Opening float is calculated automatically and not shown in the open dialog.",
          "Close Shift after Z-reports for the shift are entered.",
        ],
      },
    ],
  },
];

export function getHelpModule(moduleId) {
  const id = String(moduleId || "").trim().toLowerCase();
  return HELP_MODULES.find((module) => module.id === id) || null;
}

/** Map a route path to a help module id. */
export function helpModuleIdFromPath(pathname) {
  const path = String(pathname || "");
  if (path.startsWith("/external-sales")) return "external-sales";
  if (path.startsWith("/sales")) return "sales";
  if (path.startsWith("/inventory")) return "inventory";
  if (path.startsWith("/shift-close")) return "z-report";
  if (path.startsWith("/purchases")) return "purchases";
  if (path.startsWith("/payments-receipts")) return "payments-receipts";
  if (path.startsWith("/internal-transfers")) return "internal-transfers";
  if (path.startsWith("/parties")) return "parties";
  if (path.startsWith("/bank-accounts")) return "bank-accounts";
  if (path.startsWith("/transactions")) return "transactions";
  if (path.startsWith("/reports/end-of-day")) return "end-of-day";
  if (
    path.startsWith("/reports") ||
    path.startsWith("/reports-hub") ||
    path.startsWith("/party-reports")
  ) {
    return "reports";
  }
  return "";
}
