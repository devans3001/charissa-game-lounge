import React, { useEffect } from 'react';
import { createBrowserRouter, RouterProvider, Outlet, Navigate, useRouteError } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { queryClient } from './lib/queryClient.ts';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { LoginView } from './components/LoginView.tsx';
import { Navigation } from './components/Navigation.tsx';
import { NewSaleView } from './components/NewSaleView.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { ReconciliationView } from './components/ReconciliationView.tsx';
import { TransactionsView } from './components/TransactionsView.tsx';
import { GameManagementView } from './components/GameManagementView.tsx';
import { CashierManagementView } from './components/CashierManagementView.tsx';
import { AuditLogsView } from './components/AuditLogsView.tsx';
import { CorrectionRequestsView } from './components/CorrectionRequestsView.tsx';
import { CoinVaultView } from './components/CoinVaultView.tsx';
import { BankAccountsView } from './components/BankAccountsView.tsx';
import { SavedTabsView } from './components/SavedTabsView.tsx';
import { AnalyticsView } from './components/AnalyticsView.tsx';
import { AccountView } from './components/AccountView.tsx';
import { GameBootLoadingScreen } from './components/game-ui/index.ts';

// ========== 1. Layout: Shared shell (boot screen + navigation bar + Outlet) ==========
function RootLayout() {
  const { user, isLoading } = useAuth();
  const [bootComplete, setBootComplete] = React.useState(false);

  if (isLoading || !bootComplete) {
    return (
      <GameBootLoadingScreen
        minDurationMs={1600}
        onComplete={() => setBootComplete(true)}
      />
    );
  }

  if (!user) {
    return <LoginView />;
  }

  // Navigation renders <Outlet /> internally
  return <Navigation />;
}

import { UserRole } from './types/index.ts';

// ========== 2. Role Guard: Protect views by authorized roles ==========
function RoleGuard({
  allowedRoles,
  children,
}: {
  allowedRoles: UserRole[];
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  if (!user || !allowedRoles.includes(user.role)) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

// ========== 3. Role Default View: Cashier lands on POS; Admins, Developers & Accountants land on Dashboard ==========
function RoleDefaultView() {
  const { user } = useAuth();
  if (user?.role === 'CASHIER') {
    return <Navigate to="/newsale" replace />;
  }
  return <DashboardView />;
}

function RouteErrorBoundary() {
  const error = useRouteError();
  console.error('Route error:', error);
  return (
    <div className="p-8 text-slate-200">
      <h1 className="text-xl font-bold mb-2">Something went wrong</h1>
      <pre className="text-xs text-rose-400 whitespace-pre-wrap">
        {error instanceof Error ? error.message : String(error)}
      </pre>
    </div>
  );
}

// ========== 4. Router Configuration ==========
const router = createBrowserRouter([
  {
    path: '/',
    element: (
      <AuthProvider>
        <RootLayout />
      </AuthProvider>
    ),
    errorElement: <RouteErrorBoundary />,
    children: [
      // Default route: Cashier lands on POS, Admin/Accountant/Developer lands on Dashboard
      { index: true, element: <RoleDefaultView /> },

      {
        path: 'newsale',
        element: (
          <RoleGuard allowedRoles={['CASHIER', 'ADMIN', 'DEVELOPER']}>
            <NewSaleView />
          </RoleGuard>
        ),
      },
      {
        path: 'tabs',
        element: (
          <RoleGuard allowedRoles={['CASHIER', 'ADMIN', 'DEVELOPER']}>
            <SavedTabsView />
          </RoleGuard>
        ),
      },
      { path: 'transactions', element: <TransactionsView /> },
      {
        path: 'account-view',
        element: (
          <RoleGuard allowedRoles={['ACCOUNTANT', 'ADMIN', 'DEVELOPER']}>
            <AccountView />
          </RoleGuard>
        ),
      },
      {
        path: 'reconciliation',
        element: (
          <RoleGuard allowedRoles={['ADMIN', 'ACCOUNTANT', 'DEVELOPER']}>
            <ReconciliationView />
          </RoleGuard>
        ),
      },
      {
        path: 'analytics',
        element: (
          <RoleGuard allowedRoles={['ADMIN', 'ACCOUNTANT', 'DEVELOPER']}>
            <AnalyticsView />
          </RoleGuard>
        ),
      },
      {
        path: 'games',
        element: (
          <RoleGuard allowedRoles={['ADMIN', 'DEVELOPER']}>
            <GameManagementView />
          </RoleGuard>
        ),
      },
      {
        path: 'cashiers',
        element: (
          <RoleGuard allowedRoles={['ADMIN', 'DEVELOPER']}>
            <CashierManagementView />
          </RoleGuard>
        ),
      },
      { path: 'coinvault', element: <CoinVaultView /> },
      {
        path: 'bank_accounts',
        element: (
          <RoleGuard allowedRoles={['ADMIN', 'ACCOUNTANT', 'DEVELOPER']}>
            <BankAccountsView />
          </RoleGuard>
        ),
      },
      {
        path: 'correction_requests',
        element: (
          <RoleGuard allowedRoles={['CASHIER', 'ADMIN', 'DEVELOPER']}>
            <CorrectionRequestsView />
          </RoleGuard>
        ),
      },
      {
        path: 'audit',
        element: (
          <RoleGuard allowedRoles={['ADMIN', 'DEVELOPER']}>
            <AuditLogsView />
          </RoleGuard>
        ),
      },
    ],
  },
]);

// ========== 5. App Export ==========
export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <ToastContainer
        position="top-right"
        autoClose={10000}
        hideProgressBar={false}
        newestOnTop
        closeOnClick
        pauseOnFocusLoss
        pauseOnHover
        theme="dark"
      />
    </QueryClientProvider>
  );
}