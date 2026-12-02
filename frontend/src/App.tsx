import { Suspense, lazy } from "react";
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppShell } from "@/components/layout/AppShell";
import { AuthProvider, useAuth } from "@/lib/auth";

const AcceptGroupPage = lazy(() =>
  import("@/pages/AcceptGroupPage").then((m) => ({
    default: m.AcceptGroupPage,
  })),
);
const DirectoryPage = lazy(() =>
  import("@/pages/DirectoryPage").then((m) => ({ default: m.DirectoryPage })),
);
const DispatchPage = lazy(() =>
  import("@/pages/DispatchPage").then((m) => ({ default: m.DispatchPage })),
);
const JournalPage = lazy(() =>
  import("@/pages/JournalPage").then((m) => ({ default: m.JournalPage })),
);
const LoginPage = lazy(() =>
  import("@/pages/LoginPage").then((m) => ({ default: m.LoginPage })),
);
const MovementsPage = lazy(() =>
  import("@/pages/MovementsPage").then((m) => ({ default: m.MovementsPage })),
);
const PassportDetailPage = lazy(() =>
  import("@/pages/PassportDetailPage").then((m) => ({
    default: m.PassportDetailPage,
  })),
);
const PendingReceiptsPage = lazy(() =>
  import("@/pages/PendingReceiptsPage").then((m) => ({
    default: m.PendingReceiptsPage,
  })),
);
const ProcessBatchPage = lazy(() =>
  import("@/pages/ProcessBatchPage").then((m) => ({
    default: m.ProcessBatchPage,
  })),
);
const ReceivePage = lazy(() =>
  import("@/pages/ReceivePage").then((m) => ({ default: m.ReceivePage })),
);
const TerminalPage = lazy(() =>
  import("@/pages/TerminalPage").then((m) => ({ default: m.TerminalPage })),
);
const WarehouseDetailPage = lazy(() =>
  import("@/pages/WarehouseDetailPage").then((m) => ({
    default: m.WarehouseDetailPage,
  })),
);
const WarehouseProductPage = lazy(() =>
  import("@/pages/WarehouseProductPage").then((m) => ({
    default: m.WarehouseProductPage,
  })),
);
const WarehousesOverviewPage = lazy(() =>
  import("@/pages/WarehousesOverviewPage").then((m) => ({
    default: m.WarehousesOverviewPage,
  })),
);
const WarehouseDispatchPage = lazy(() =>
  import("@/pages/WarehouseDispatchPage").then((m) => ({
    default: m.WarehouseDispatchPage,
  })),
);
const WaybillDetailPage = lazy(() =>
  import("@/pages/WaybillDetailPage").then((m) => ({
    default: m.WaybillDetailPage,
  })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function PageLoader() {
  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
      <div className="text-sm font-medium text-[#64748B]">
        Загрузка системы...
      </div>
    </div>
  );
}

function ProtectedWorkspace() {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <PageLoader />;
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return (
    <AppShell>
      <Suspense fallback={<PageLoader />}>
        <Outlet />
      </Suspense>
    </AppShell>
  );
}

function PublicLoginRoute() {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return <PageLoader />;
  }
  if (user) {
    return <Navigate to="/terminal" replace />;
  }
  return (
    <Suspense fallback={<PageLoader />}>
      <LoginPage />
    </Suspense>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<PublicLoginRoute />} />
            <Route element={<ProtectedWorkspace />}>
              <Route index element={<Navigate to="/terminal" replace />} />
              <Route path="terminal" element={<TerminalPage />} />
              <Route path="terminal/receive" element={<ReceivePage />} />
              <Route path="terminal/dispatch" element={<DispatchPage />} />
              <Route
                path="terminal/process/:code"
                element={<ProcessBatchPage />}
              />
              <Route path="pending" element={<PendingReceiptsPage />} />
              <Route
                path="pending/accept-group/:groupId"
                element={<AcceptGroupPage />}
              />
              <Route path="warehouses" element={<WarehousesOverviewPage />} />
              <Route
                path="warehouses/:storeId"
                element={<WarehouseDetailPage />}
              />
              <Route
                path="warehouses/:storeId/dispatch"
                element={<WarehouseDispatchPage />}
              />
              <Route
                path="warehouses/:storeId/products/:productId"
                element={<WarehouseProductPage />}
              />
              <Route path="passports/:code" element={<PassportDetailPage />} />
              <Route
                path="waybills/:batchNumber"
                element={<WaybillDetailPage />}
              />
              <Route path="movements" element={<MovementsPage />} />
              <Route
                path="directory"
                element={<DirectoryPage initialTab="products" />}
              />
              <Route
                path="directory/products"
                element={<DirectoryPage initialTab="products" />}
              />
              <Route
                path="directory/stores"
                element={<DirectoryPage initialTab="stores" />}
              />
              <Route
                path="directory/suppliers"
                element={<DirectoryPage initialTab="suppliers" />}
              />
              <Route
                path="directory/users"
                element={<DirectoryPage initialTab="users" />}
              />
              <Route
                path="products"
                element={<DirectoryPage initialTab="products" />}
              />
              <Route
                path="stores"
                element={<DirectoryPage initialTab="stores" />}
              />
              <Route
                path="suppliers"
                element={<DirectoryPage initialTab="suppliers" />}
              />
              <Route
                path="users"
                element={<DirectoryPage initialTab="users" />}
              />
              <Route path="history" element={<JournalPage />} />
              <Route path="*" element={<Navigate to="/terminal" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}

export default App;
