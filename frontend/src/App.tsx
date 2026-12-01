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
import { AcceptGroupPage } from "@/pages/AcceptGroupPage";
import { DirectoryPage } from "@/pages/DirectoryPage";
import { DispatchPage } from "@/pages/DispatchPage";
import { JournalPage } from "@/pages/JournalPage";
import { LoginPage } from "@/pages/LoginPage";
import { MovementsPage } from "@/pages/MovementsPage";
import { PassportDetailPage } from "@/pages/PassportDetailPage";
import { PendingReceiptsPage } from "@/pages/PendingReceiptsPage";
import { ProcessBatchPage } from "@/pages/ProcessBatchPage";
import { ReceivePage } from "@/pages/ReceivePage";
import { TerminalPage } from "@/pages/TerminalPage";
import { WarehouseDetailPage } from "@/pages/WarehouseDetailPage";
import { WarehouseDispatchPage } from "@/pages/WarehouseDispatchPage";
import { WarehouseProductPage } from "@/pages/WarehouseProductPage";
import { WarehousesOverviewPage } from "@/pages/WarehousesOverviewPage";
import { WaybillDetailPage } from "@/pages/WaybillDetailPage";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function ProtectedWorkspace() {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="text-sm font-medium text-[#64748B]">
          Загрузка системы...
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

function PublicLoginRoute() {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="text-sm font-medium text-[#64748B]">
          Загрузка системы...
        </div>
      </div>
    );
  }
  if (user) {
    return <Navigate to="/terminal" replace />;
  }
  return <LoginPage />;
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
              <Route path="terminal/process/:code" element={<ProcessBatchPage />} />
              <Route path="pending" element={<PendingReceiptsPage />} />
              <Route path="pending/accept-group/:groupId" element={<AcceptGroupPage />} />
              <Route path="warehouses" element={<WarehousesOverviewPage />} />
              <Route path="warehouses/:storeId" element={<WarehouseDetailPage />} />
              <Route path="warehouses/:storeId/dispatch" element={<WarehouseDispatchPage />} />
              <Route path="warehouses/:storeId/products/:productId" element={<WarehouseProductPage />} />
              <Route path="passports/:code" element={<PassportDetailPage />} />
              <Route path="waybills/:batchNumber" element={<WaybillDetailPage />} />
              <Route path="movements" element={<MovementsPage />} />
              <Route path="directory" element={<DirectoryPage initialTab="products" />} />
              <Route path="directory/products" element={<DirectoryPage initialTab="products" />} />
              <Route path="directory/stores" element={<DirectoryPage initialTab="stores" />} />
              <Route path="directory/suppliers" element={<DirectoryPage initialTab="suppliers" />} />
              <Route path="directory/users" element={<DirectoryPage initialTab="users" />} />
              <Route path="products" element={<DirectoryPage initialTab="products" />} />
              <Route path="stores" element={<DirectoryPage initialTab="stores" />} />
              <Route path="suppliers" element={<DirectoryPage initialTab="suppliers" />} />
              <Route path="users" element={<DirectoryPage initialTab="users" />} />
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
