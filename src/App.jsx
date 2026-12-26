// src/App.jsx
import { Routes, Route, Navigate } from "react-router-dom";
import { useAuth } from "./context/AuthContext";

import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import Clients from "./pages/Clients";
import Parties from "./pages/Parties.jsx";
import Transactions from "./pages/Transactions";
import Inventory from "./pages/Inventory";
import StaffInventory from "./pages/StaffInventory";
import InventoryDailyExpense from "./pages/InventoryDailyExpense";
import Reports from "./pages/Reports";
import ReportsHub from "./pages/ReportsHub";
import PartyReports from "./pages/PartyReports";
import SuperAdmin from "./pages/SuperAdmin";
import Sales from "./pages/Sales"; // ✅ NEW
import RestaurantSales from "./pages/RestaurantSales";
import RestaurantMenuSetup from "./pages/RestaurantMenuSetup";
import QrMenu from "./pages/QrMenu.jsx";
import ExternalSales from "./pages/ExternalSales";
import ShiftClose from "./pages/ShiftClose";
import PurchaseExpenseEntry from "./pages/PurchaseExpenseEntry";
import PurchaseOrders from "./pages/PurchaseOrders";
import PurchaseBills from "./pages/PurchaseBills.jsx";
import PaymentReceiptEntry from "./pages/PaymentReceiptEntry";
import InternalTransferEntry from "./pages/InternalTransferEntry";
import BankAccounts from "./pages/BankAccounts";
import EndOfDay from "./pages/EndOfDay";
import PosDayDetails from "./pages/PosDayDetails.jsx";
import Documents from "./pages/Documents.jsx";
import ShopDay from "./pages/ShopDay.jsx";
import PosRecipes from "./pages/PosRecipes.jsx";
import UsageCheck from "./pages/UsageCheck.jsx";
import DailyMatch from "./pages/DailyMatch.jsx";
import MonthClose from "./pages/MonthClose.jsx";
import DayDesk from "./pages/DayDesk.jsx";
import Help from "./pages/Help";


// ✅ NEW: Range Txn Reports (6 tabs)
import TxnReports from "./pages/TxnReports.jsx";
import DeliveryApp from "./delivery/DeliveryApp.jsx";

import ProtectedRoute from "./components/ProtectedRoute";
import RoleRoute from "./components/RoleRoute";
import RequireActiveShift from "./components/RequireActiveShift";
import Layout from "./components/Layout";

export default function App() {
  const { user, authLoading, isDeliveryBoy, isStaff } = useAuth();

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100">
        Loading…
      </div>
    );
  }

  const postLoginPath = isDeliveryBoy
    ? "/delivery"
    : isStaff
      ? "/staff-inventory"
      : "/dashboard";

  return (
    <Routes>
      {/* Public */}
      <Route
        path="/"
        element={
          <Navigate to={user ? postLoginPath : "/login"} replace />
        }
      />

      <Route
        path="/login"
        element={user ? <Navigate to={postLoginPath} replace /> : <Login />}
      />

      {/* GTCT Delivery Entry (SPA path — works on hosting that only serves index.html) */}
      <Route path="/delivery" element={<DeliveryApp />} />
      <Route
        path="/delivery.html"
        element={<Navigate to="/delivery" replace />}
      />

      {/* Delivery boys stay on Delivery Entry — not Analytics shell */}
      {isDeliveryBoy ? (
        <Route path="*" element={<Navigate to="/delivery" replace />} />
      ) : null}

      {/* Protected + Layout */}
      <Route
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route
          path="/dashboard"
          element={
            isDeliveryBoy ? (
              <Navigate to="/delivery" replace />
            ) : isStaff ? (
              <Navigate to="/staff-inventory" replace />
            ) : (
              <Dashboard />
            )
          }
        />

        {/* ✅ Super Admin only (Admins cannot add clients) */}
        <Route
          path="/clients"
          element={
            <RoleRoute allow={["super_admin"]}>
              <Clients />
            </RoleRoute>
          }
        />

        {/* ✅ Sales module (Admin + Super Admin only) */}
        <Route
          path="/sales"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <RequireActiveShift>
                <Sales />
              </RequireActiveShift>
            </RoleRoute>
          }
        />
        <Route
          path="/restaurant-sales"
          element={
            <RoleRoute
              allow={["admin", "shop_admin", "super_admin", "staff"]}
            >
              <RequireActiveShift>
                <RestaurantSales />
              </RequireActiveShift>
            </RoleRoute>
          }
        />
        {/* Daily Match: counted vs expected per account per day, and what is still open for the office */}
        <Route
          path="/reports/daily-match"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <DailyMatch />
            </RoleRoute>
          }
        />
        {/* Day desk: finish any past POS day without an Analytics shift */}
        <Route
          path="/day-desk"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <DayDesk />
            </RoleRoute>
          }
        />
        {/* Month close: stock value at each month end, for the owner's profit report */}
        <Route
          path="/month-close"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <MonthClose />
            </RoleRoute>
          }
        />
        {/* Usage check: sales × recipes vs usage entered by staff */}
        <Route
          path="/usage-check"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <UsageCheck />
            </RoleRoute>
          }
        />
        {/* Recipes for POS menu items: what one sale uses (for the usage check) */}
        <Route
          path="/pos-recipes"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <PosRecipes />
            </RoleRoute>
          }
        />
        {/* QR menu: customer menu page link, languages, photos (POS shops) */}
        <Route
          path="/qr-menu"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <QrMenu />
            </RoleRoute>
          }
        />
        <Route
          path="/restaurant-menu"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <RestaurantMenuSetup />
            </RoleRoute>
          }
        />
        {/* External Sales / Sales Bill Entry (not a POS checkout) */}
        <Route
          path="/external-sales"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <RequireActiveShift>
                <ExternalSales />
              </RequireActiveShift>
            </RoleRoute>
          }
        />
        {/* Shop page (Basic package shops, no GTCT POS): own day, no Analytics shift needed */}
        <Route
          path="/shop"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin", "staff"]}>
              <ShopDay />
            </RoleRoute>
          }
        />
        {/* Z-Report entry (requires an open shift; open/close via global status bar) */}
        <Route
          path="/shift-close"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin", "staff"]}>
              <RequireActiveShift>
                <ShiftClose />
              </RequireActiveShift>
            </RoleRoute>
          }
        />
        <Route
          path="/purchases"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <RequireActiveShift>
                <PurchaseExpenseEntry />
              </RequireActiveShift>
            </RoleRoute>
          }
        />
        <Route
          path="/purchase-bills"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <PurchaseBills />
            </RoleRoute>
          }
        />
        <Route
          path="/purchase-orders"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <PurchaseOrders />
            </RoleRoute>
          }
        />
        <Route
          path="/payments-receipts"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <RequireActiveShift>
                <PaymentReceiptEntry />
              </RequireActiveShift>
            </RoleRoute>
          }
        />
        <Route
          path="/internal-transfers"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <RequireActiveShift>
                <InternalTransferEntry />
              </RequireActiveShift>
            </RoleRoute>
          }
        />

        <Route
          path="/inventory"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
                <Inventory />
            </RoleRoute>
          }
        />
        <Route
          path="/staff-inventory"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin", "staff"]}>
              <RequireActiveShift>
                <StaffInventory />
              </RequireActiveShift>
            </RoleRoute>
          }
        />
        <Route
          path="/inventory-daily-expense"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <InventoryDailyExpense />
            </RoleRoute>
          }
        />
        <Route
          path="/parties"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <Parties />
            </RoleRoute>
          }
        />
        <Route
          path="/bank-accounts"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <BankAccounts />
            </RoleRoute>
          }
        />
        <Route
          path="/transactions"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin"]}>
              <Transactions />
            </RoleRoute>
          }
        />
        <Route
          path="/party-reports"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin", "partner"]}>
              <PartyReports />
            </RoleRoute>
          }
        />

        <Route
          path="/reports"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin", "partner"]}>
              <Reports />
            </RoleRoute>
          }
        />
        <Route
          path="/reports-hub"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin", "partner"]}>
              <ReportsHub />
            </RoleRoute>
          }
        />
        <Route
          path="/reports/end-of-day"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin", "partner"]}>
              <EndOfDay />
            </RoleRoute>
          }
        />
        <Route
          path="/reports/pos-day"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin", "partner"]}>
              <PosDayDetails />
            </RoleRoute>
          }
        />
        <Route
          path="/documents"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin", "partner", "staff"]}>
              <Documents />
            </RoleRoute>
          }
        />
        <Route path="/help" element={<Help />} />

        {/* ✅ NEW: Transaction Range Reports (6 tabs) */}
        <Route
          path="/reports/transactions"
          element={
            <RoleRoute allow={["admin", "shop_admin", "super_admin", "partner"]}>
              <TxnReports />
            </RoleRoute>
          }
        />

        {/* ✅ Super Admin Console */}
        <Route
          path="/superadmin"
          element={
            <RoleRoute allow={["super_admin"]}>
              <SuperAdmin />
            </RoleRoute>
          }
        />
      </Route>

      {/* 404 */}
      <Route
        path="*"
        element={
          <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100">
            404 - Page Not Found
          </div>
        }
      />
    </Routes>
  );
}
