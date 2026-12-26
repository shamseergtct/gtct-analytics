// src/components/Layout.jsx
import { useEffect, useMemo, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useClient } from "../context/ClientContext";

import ShiftStatusBar from "./ShiftStatusBar";
import ShopAdminOpsGate from "./ShopAdminOpsGate";
import UnsavedDraftGuard from "./UnsavedDraftGuard";
import NotificationPanel from "./NotificationPanel";
import {
  Menu,
  X,
  LayoutDashboard,
  Users,
  ArrowLeftRight,
  BarChart3,
  UserCircle2,
  LogOut,
  Building2,
  Shield,
  Package,
  ShoppingCart,
  ClipboardList,
  FileText,
  Clock3,
  ReceiptText,
  FileSpreadsheet,
  HandCoins,
  CalendarCheck2,
  RefreshCcw,
  Landmark,
  ArrowLeft,
  Home,
  CircleHelp,
  PanelLeftClose,
  PanelLeftOpen,
  Inbox,
  Store,
  QrCode,
} from "lucide-react";
import { countWaiting, isOfficeRole, markDoc } from "../utils/clientDocs.js";
import FloatingBill from "./FloatingBill.jsx";
import { closeBill, getOpenBill, onBillChange } from "../utils/billFloat.js";

const SIDEBAR_STORAGE_KEY = "gtct.sidebarOpen";

function readSidebarOpen() {
  try {
    const raw = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

export default function Layout() {
  const { user, role, isSuperAdmin, logout, displayName, profile } = useAuth();

  const { clients, activeClientId, activeClientData, setActiveClient, loadingClients } =
    useClient();

  const nav = useNavigate();
  const location = useLocation();
  // Office (shop admin / super admin): documents waiting for this shop (menu badge).
  const [waitingDocs, setWaitingDocs] = useState({ key: "", n: 0 });
  // Client document floating over every page until closed.
  const [openBill, setOpenBill] = useState(() => ({ id: getOpenBill(), rev: 0 }));
  useEffect(() => onBillChange(() => setOpenBill((b) => ({ id: getOpenBill(), rev: b.rev + 1 }))), []);
  const openBillId = openBill.id;
  const docsKey = isOfficeRole(role) && activeClientId ? `${activeClientId}|${location.pathname}` : "";
  useEffect(() => {
    if (!docsKey) return undefined;
    let alive = true;
    countWaiting(docsKey.split("|")[0])
      .then((n) => { if (alive) setWaitingDocs({ key: docsKey, n }); })
      .catch(() => { if (alive) setWaitingDocs({ key: docsKey, n: 0 }); });
    return () => { alive = false; };
  }, [docsKey]);
  const waitingCount = waitingDocs.key === docsKey ? waitingDocs.n : 0;
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(readSidebarOpen);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarOpen ? "1" : "0");
    } catch {
      // ignore storage failures
    }
  }, [sidebarOpen]);

  const isPartner = role === "partner";
  const isStaff = role === "staff";
  const partnerCanSwitchShop = isPartner && !loadingClients && clients.length >= 2;
  const staffCanSwitchShop = isStaff && !loadingClients && clients.length >= 2;
  const showClientDropdownDesktop =
    (!isPartner && !isStaff) || partnerCanSwitchShop || staffCanSwitchShop;
  const showClientDropdownMobile =
    (!isPartner && !isStaff) || partnerCanSwitchShop || staffCanSwitchShop;
  const homePath = isPartner
    ? "/reports-hub"
    : isStaff
      ? "/staff-inventory"
      : "/dashboard";
  const isHome =
    location.pathname === homePath ||
    location.pathname === "/dashboard" ||
    (isPartner && location.pathname === "/reports") ||
    (isStaff && location.pathname === "/staff-inventory");

  useEffect(() => {
    if (mobileOpen) document.body.style.overflow = "hidden";
    else document.body.style.overflow = "";
    return () => (document.body.style.overflow = "");
  }, [mobileOpen]);

  const handleLogout = async () => {
    if (!window.confirm("Are you sure you want to log out?")) return;
    try {
      await logout();
      nav("/login", { replace: true });
    } catch (e) {
      console.error("Logout failed:", e);
    }
  };

  const handleBack = () => {
    if (window.history.length > 1) {
      nav(-1);
      return;
    }
    nav(homePath);
  };

  const handleHome = () => {
    nav(homePath);
  };

  const navButtonClass =
    "inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-2.5 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800 hover:text-white transition-colors";

  const linkClass = ({ isActive }) =>
    [
      "flex items-center gap-3 rounded-xl px-3 py-2 text-sm transition",
      isActive
        ? "bg-slate-800/70 text-white"
        : "text-slate-300 hover:bg-slate-800/40 hover:text-white",
    ].join(" ");

  const activeBadge =
    activeClientData?.name ? (
      <span className="hidden sm:inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-200">
        Active: {activeClientData.name}
      </span>
    ) : (
      <span className="hidden sm:inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-xs text-amber-200">
        No active client
      </span>
    );

  const baseNavItems = useMemo(
    () => [
      { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
      // Basic package shops (no GTCT POS): the shop's day — Z-report, money, orders.
      ...(activeClientData?.moneyEntry === "WEB" ? [{ to: "/shop", label: "Shop", icon: Store }] : []),
      { to: "/clients", label: "Clients", icon: Users },
      { to: "/sales", label: "Sales", icon: ShoppingCart },
      { to: "/restaurant-sales", label: "Restaurant Sales", icon: ShoppingCart },
      { to: "/restaurant-menu", label: "Menu Setup", icon: Package },
      ...(activeClientData?.shop_type === "restaurant" && activeClientData?.moneyEntry !== "WEB" ? [{ to: "/pos-recipes", label: "Recipes", icon: ClipboardList }] : []),
      ...(activeClientData?.shop_type === "restaurant" && activeClientData?.moneyEntry !== "WEB" ? [{ to: "/qr-menu", label: "QR Menu", icon: QrCode }] : []),
      { to: "/external-sales", label: "External Sales", icon: ClipboardList },
      { to: "/shift-close", label: "Z-Report", icon: Clock3 },
      { to: "/purchase-bills", label: "Purchases", icon: ReceiptText },
      { to: "/purchases", label: "Expenses", icon: ReceiptText },
      { to: "/documents", label: "Documents", icon: Inbox },
      { to: "/purchase-orders", label: "Purchase Orders", icon: FileSpreadsheet },
      { to: "/payments-receipts", label: "Payments & Receipts", icon: HandCoins },
      { to: "/internal-transfers", label: "Internal Transfers", icon: RefreshCcw },
      { to: "/parties", label: "Parties", icon: Building2 },
      { to: "/bank-accounts", label: "Bank Accounts", icon: Landmark },
      { to: "/transactions", label: "Transactions", icon: ArrowLeftRight },
      { to: "/inventory", label: "Inventory", icon: Package },
      { to: "/reports-hub", label: "Reports Hub", icon: BarChart3 },
      { to: "/reports", label: "Daily Pulse", icon: BarChart3 },
      { to: "/reports/end-of-day", label: "End of Day", icon: CalendarCheck2 },
      ...(activeClientData?.shop_type === "restaurant" ? [{ to: "/reports/pos-day", label: "POS Day Details", icon: FileText }] : []),
      ...(activeClientData?.shop_type === "restaurant" || activeClientData?.moneyEntry === "WEB" ? [{ to: "/reports/daily-match", label: "Daily Match", icon: CalendarCheck2 }] : []),
      ...(activeClientData?.shop_type === "restaurant" && activeClientData?.moneyEntry !== "WEB" ? [{ to: "/day-desk", label: "Day Desk", icon: CalendarCheck2 }] : []),
      { to: "/reports/transactions", label: "Range Reports", icon: FileText },
      { to: "/party-reports", label: "Party Reports", icon: BarChart3 },
      { to: "/help", label: "Help", icon: CircleHelp },
    ],
    [activeClientData?.shop_type, activeClientData?.moneyEntry]
  );

  const navItems = useMemo(() => {
    if (isPartner) {
      return [
        { to: "/reports-hub", label: "Reports Hub", icon: BarChart3 },
        { to: "/reports", label: "Daily Pulse", icon: BarChart3 },
        { to: "/reports/end-of-day", label: "End of Day", icon: CalendarCheck2 },
        ...(activeClientData?.shop_type === "restaurant" ? [{ to: "/reports/pos-day", label: "POS Day Details", icon: FileText }] : []),
        { to: "/reports/transactions", label: "Range Reports", icon: FileText },
        { to: "/party-reports", label: "Party Reports", icon: BarChart3 },
        { to: "/documents", label: "Documents", icon: Inbox },
        { to: "/help", label: "Help", icon: CircleHelp },
      ];
    }

    if (isStaff) {
      return [
        // Chosen staff: Basic shop = enter the day; GTCT POS shop = see the day the POS sent, and orders.
        ...(profile?.shopMoney === true ? [{ to: "/shop", label: "Shop", icon: Store }] : []),
        { to: "/restaurant-sales", label: "Restaurant Sales", icon: ShoppingCart },
        // Restaurant shops: staff fill the Z-report from the POS and link customers / banks (saving stays with shop admin).
        // Basic shops: staff enter the Z-report on the Shop page (simple steps), not here.
        // Staff with the Shop page use it instead of the full Z-Report page.
        ...(activeClientData?.shop_type === "restaurant" && activeClientData?.moneyEntry !== "WEB" && profile?.shopMoney !== true ? [{ to: "/shift-close", label: "Z-Report", icon: Clock3 }] : []),
        { to: "/staff-inventory", label: "Staff Inventory", icon: Package },
        { to: "/documents", label: "Documents", icon: Inbox },
        { to: "/help", label: "Help", icon: CircleHelp },
      ];
    }

    const items = [...baseNavItems];
    const inventoryNavIndex = items.findIndex((row) => row.to === "/inventory");
    const inventoryExtraNav = [
      {
        to: "/staff-inventory",
        label: "Staff Inventory",
        icon: Package,
      },
      {
        to: "/inventory-daily-expense",
        label: "Daily Inv. Expense",
        icon: ReceiptText,
      },
      ...(activeClientData?.shop_type === "restaurant" && activeClientData?.moneyEntry !== "WEB"
        ? [{ to: "/usage-check", label: "Usage Check", icon: BarChart3 }] : []),
      { to: "/month-close", label: "Month Close", icon: CalendarCheck2 },
    ];
    if (inventoryNavIndex >= 0) {
      items.splice(inventoryNavIndex + 1, 0, ...inventoryExtraNav);
    } else {
      items.push(...inventoryExtraNav);
    }
    if (role === "super_admin") {
      items.unshift({ to: "/superadmin", label: "Super Admin", icon: Shield });
    }
    return items;
  }, [baseNavItems, role, isPartner, isStaff, activeClientData?.shop_type, activeClientData?.moneyEntry, profile?.shopMoney]);

  const noAccessibleShops = !isSuperAdmin && !loadingClients && clients.length === 0;

  const roleLabel =
    role === "super_admin"
      ? "Super Admin"
      : role === "shop_admin"
        ? "Shop Admin"
        : role === "partner"
          ? "Partner"
          : role === "staff"
            ? "Staff"
            : "Admin";

  return (
    <div className="min-h-dvh min-w-0 bg-slate-950 text-slate-100">
      <header className="fixed top-0 left-0 right-0 z-40 h-16 border-b border-slate-800/70 bg-slate-950/80 backdrop-blur">
        <div
          className={`flex h-full min-w-0 items-center justify-between gap-2 px-3 sm:px-4 transition-[padding] duration-200 ${
            sidebarOpen ? "lg:pl-72" : "lg:pl-4"
          }`}
        >
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-3">
            <button
              className="lg:hidden inline-flex items-center justify-center rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 hover:bg-slate-800"
              onClick={() => setMobileOpen(true)}
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>

            <button
              type="button"
              className="hidden lg:inline-flex items-center justify-center rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 hover:bg-slate-800"
              onClick={() => setSidebarOpen((open) => !open)}
              aria-label={sidebarOpen ? "Close sidebar" : "Open sidebar"}
              title={sidebarOpen ? "Close sidebar" : "Open sidebar"}
            >
              {sidebarOpen ? (
                <PanelLeftClose className="h-5 w-5" />
              ) : (
                <PanelLeftOpen className="h-5 w-5" />
              )}
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleBack}
                className={navButtonClass}
                aria-label="Go back"
                title="Back"
              >
                <ArrowLeft className="h-4 w-4" />
                <span className="hidden sm:inline">Back</span>
              </button>
              <button
                type="button"
                onClick={handleHome}
                disabled={isHome}
                className={`${navButtonClass} disabled:cursor-default disabled:opacity-50 disabled:hover:bg-slate-900`}
                aria-label="Go home"
                title="Home"
              >
                <Home className="h-4 w-4" />
                <span className="hidden sm:inline">Home</span>
              </button>
            </div>

            <div className="hidden min-[420px]:flex flex-col leading-tight">
              <span className="text-lg font-bold tracking-tight">GTCT Analytics</span>
              <span className="text-xs text-slate-400">
                {role === "super_admin"
                  ? "Super Admin Console"
                  : isPartner
                  ? "Partner Reports"
                  : "Remote Bookkeeping"}
              </span>
            </div>

            {activeBadge}
          </div>

          <div className="flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-3">
            {showClientDropdownDesktop ? (
              <div className="hidden md:block max-w-[220px]">
                <select
                  className="w-full max-w-[220px] truncate rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:ring-2 focus:ring-slate-500 disabled:opacity-60"
                  value={activeClientId || ""}
                  disabled={loadingClients || noAccessibleShops}
                  onChange={(e) => {
                    setActiveClient(e.target.value);
                    nav(isPartner ? "/reports" : "/dashboard");
                  }}
                >
                  <option value="" disabled>
                    {loadingClients
                      ? "Loading shops…"
                      : noAccessibleShops
                      ? "No shops assigned"
                      : "Select client…"}
                  </option>

                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name || c.id}
                    </option>
                  ))}
                </select>

                {noAccessibleShops ? (
                  <div className="mt-1 text-[11px] text-amber-300/80">
                    Your account has no shops assigned. Contact Super Admin.
                  </div>
                ) : null}
              </div>
            ) : null}

            <NotificationPanel />

            <div className="hidden sm:flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2">
              <UserCircle2 className="h-5 w-5 text-slate-300" />
              <div className="leading-tight">
                <div className="text-sm font-medium text-slate-100">
                  {displayName || user?.email || "User"}
                </div>
                <div className="text-xs text-slate-400">
                  {role ? `Role: ${roleLabel}` : "Signed in"}
                </div>
              </div>
            </div>

            <button
              onClick={handleLogout}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-2.5 py-2 text-sm font-semibold text-slate-950 hover:opacity-90 sm:px-3"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </div>
      </header>

      <aside
        className={`hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:w-68 lg:flex-col lg:border-r lg:border-slate-800/70 lg:bg-slate-950 transition-transform duration-200 ${
          sidebarOpen ? "lg:translate-x-0" : "lg:-translate-x-full"
        }`}
        aria-hidden={!sidebarOpen}
      >
        <div className="h-16 border-b border-slate-800/70 px-5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleHome}
            className="flex min-w-0 items-center gap-2 rounded-xl text-left hover:opacity-90"
            title="Home"
          >
            <div className="h-9 w-9 shrink-0 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center">
              <BarChart3 className="h-5 w-5 text-slate-200" />
            </div>
            <div className="min-w-0 leading-tight">
              <div className="font-bold truncate">GTCT Analytics</div>
              <div className="text-xs text-slate-400 truncate">
                {activeClientData?.name ||
                  (noAccessibleShops ? "No shops assigned" : "No client selected")}
              </div>
            </div>
          </button>
          <button
            type="button"
            className="inline-flex shrink-0 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 px-2.5 py-2 hover:bg-slate-800"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
            title="Close sidebar"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className={linkClass} tabIndex={sidebarOpen ? 0 : -1}>
              {Icon ? <Icon className="h-4 w-4" /> : null}
              {label}
              {to === "/documents" && waitingCount ? (
                <span className="ml-auto rounded-full bg-amber-500 px-2 text-xs font-semibold text-black">{waitingCount}</span>
              ) : null}
            </NavLink>
          ))}
        </nav>
      </aside>

      {mobileOpen ? (
        <div className="lg:hidden fixed inset-0 z-50">
          <div className="absolute inset-0 bg-black/60" onClick={() => setMobileOpen(false)} />
          {/* Phone menu: header, Back/Home and shop stay put; the list scrolls on its own. */}
          <div className="absolute inset-y-0 left-0 flex w-[min(18rem,85vw)] flex-col bg-slate-950 border-r border-slate-800/70">
            <div className="h-16 shrink-0 border-b border-slate-800/70 px-4 flex items-center justify-between">
              <div className="font-bold">Menu</div>
              <button
                className="inline-flex items-center justify-center rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 hover:bg-slate-800"
                onClick={() => setMobileOpen(false)}
                aria-label="Close menu"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex shrink-0 gap-2 border-b border-slate-800/70 p-4">
              <button
                type="button"
                onClick={() => {
                  handleBack();
                  setMobileOpen(false);
                }}
                className={`${navButtonClass} flex-1 justify-center`}
              >
                <ArrowLeft className="h-4 w-4" />
                Back
              </button>
              <button
                type="button"
                onClick={() => {
                  handleHome();
                  setMobileOpen(false);
                }}
                className={`${navButtonClass} flex-1 justify-center`}
              >
                <Home className="h-4 w-4" />
                Home
              </button>
            </div>

            {showClientDropdownMobile ? (
              <div className="shrink-0 p-4 border-b border-slate-800/70">
                <div className="text-xs text-slate-400 mb-2">Active Client</div>
                <select
                  className="w-full rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:ring-2 focus:ring-slate-500 disabled:opacity-60"
                  value={activeClientId || ""}
                  disabled={loadingClients || noAccessibleShops}
                  onChange={(e) => {
                    setActiveClient(e.target.value);
                    nav(isPartner ? "/reports" : "/dashboard");
                    setMobileOpen(false);
                  }}
                >
                  <option value="" disabled>
                    {loadingClients
                      ? "Loading shops…"
                      : noAccessibleShops
                      ? "No shops assigned"
                      : "Select client…"}
                  </option>

                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name || c.id}
                    </option>
                  ))}
                </select>

                {noAccessibleShops ? (
                  <div className="mt-2 text-[11px] text-amber-300/80">
                    No shops assigned. Contact Super Admin.
                  </div>
                ) : null}
              </div>
            ) : null}

            <nav className="min-h-0 flex-1 overflow-y-auto overscroll-contain space-y-1 p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
              {navItems.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  className={linkClass}
                  onClick={() => setMobileOpen(false)}
                >
                  {Icon ? <Icon className="h-4 w-4" /> : null}
                  {label}
                  {to === "/documents" && waitingCount ? (
                    <span className="ml-auto rounded-full bg-amber-500 px-2 text-xs font-semibold text-black">{waitingCount}</span>
                  ) : null}
                </NavLink>
              ))}
            </nav>
          </div>
        </div>
      ) : null}

      <main
        className={`min-w-0 pt-16 transition-[padding] duration-200 ${
          sidebarOpen ? "lg:pl-72" : "lg:pl-0"
        }`}
      >
        <ShopAdminOpsGate>
          <ShiftStatusBar />
          <UnsavedDraftGuard />
          <div className="mx-auto w-full min-w-0 max-w-[1600px] p-3 sm:p-4 md:p-6">
            <Outlet />
            {openBillId ? (
              <FloatingBill
                key={`${openBillId}:${openBill.rev}`}
                docId={openBillId}
                clientId={activeClientId}
                onClose={closeBill}
                onDone={isOfficeRole(role) ? async (d) => {
                  try {
                    await markDoc(d.id, "ENTERED", user, displayName, { note: "Done" });
                    closeBill();
                  } catch (err) {
                    window.alert(err?.message || "Could not mark it done.");
                  }
                } : undefined}
              />
            ) : null}
          </div>
        </ShopAdminOpsGate>
      </main>
    </div>
  );
}
