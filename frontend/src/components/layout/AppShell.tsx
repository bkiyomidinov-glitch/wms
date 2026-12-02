import React from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  ClipboardList,
  Inbox,
  Layers,
  LogOut,
  ScanBarcode,
  Warehouse,
  type LucideIcon,
} from "lucide-react";
import { apiRequest } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, ROLE_LABELS } from "@/lib/utils";

export type AppRoute =
  | "terminal"
  | "pending"
  | "warehouses"
  | "movements"
  | "directory"
  | "history"
  | "products"
  | "stores"
  | "users";

interface NavItem {
  id: AppRoute;
  path: string;
  label: string;
  icon: LucideIcon;
  permissionCheck: (user: any) => boolean;
}

const NAV_ITEMS: NavItem[] = [
  {
    id: "terminal",
    path: "/terminal",
    label: "ТЕРМИНАЛ",
    icon: ScanBarcode,
    permissionCheck: (u) =>
      u.role === "SUPER_ADMIN" ||
      Boolean(u.permissions?.can_inbound) ||
      Boolean(u.permissions?.can_outbound),
  },
  {
    id: "pending",
    path: "/pending",
    label: "ОЖИДАЕТ",
    icon: Inbox,
    permissionCheck: (u) => {
      if (u.role === "SUPER_ADMIN" || u.role === "DIRECTOR") return true;
      return Boolean(u.permissions?.can_inbound);
    },
  },
  {
    id: "warehouses",
    path: "/warehouses",
    label: "СКЛАДЫ",
    icon: Warehouse,
    permissionCheck: (u) =>
      u.role === "SUPER_ADMIN" || Boolean(u.permissions?.can_view_stock),
  },
  {
    id: "movements",
    path: "/movements",
    label: "ДВИЖЕНИЕ",
    icon: ArrowLeftRight,
    permissionCheck: (u) =>
      u.role === "SUPER_ADMIN" || Boolean(u.permissions?.can_view_movements),
  },
  {
    id: "directory",
    path: "/directory",
    label: "СПРАВОЧНИК",
    icon: Layers,
    permissionCheck: (u) =>
      u.role === "SUPER_ADMIN" ||
      Boolean(u.permissions?.can_manage_products) ||
      Boolean(u.permissions?.can_manage_stores) ||
      Boolean(u.permissions?.can_manage_users),
  },
  {
    id: "history",
    path: "/history",
    label: "ИСТОРИЯ",
    icon: ClipboardList,
    permissionCheck: () => true,
  },
];

interface AppShellProps {
  activeRoute?: AppRoute;
  onNavigate?: (route: AppRoute) => void;
  children?: React.ReactNode;
}

export function AppShell({ activeRoute, onNavigate, children }: AppShellProps) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  // Fetch pending receipts count
  const { data: pendingItems = [] } = useQuery({
    queryKey: ["passports", "pending-receipts"],
    queryFn: () => apiRequest<any[]>("/api/v1/passports/pending-receipts"),
    refetchInterval: 10_000,
    enabled: Boolean(user),
  });
  const pendingCount = pendingItems.length;

  if (!user) return null;

  // Determine current active section from location path or prop
  const currentPath = location.pathname.toLowerCase();
  let resolvedRoute: AppRoute = "terminal";
  if (currentPath.startsWith("/pending")) resolvedRoute = "pending";
  else if (
    currentPath.startsWith("/warehouses") ||
    currentPath.startsWith("/passports") ||
    currentPath.startsWith("/waybills")
  ) resolvedRoute = "warehouses";
  else if (currentPath.startsWith("/movements")) resolvedRoute = "movements";
  else if (
    currentPath.startsWith("/directory") ||
    currentPath.startsWith("/products") ||
    currentPath.startsWith("/stores") ||
    currentPath.startsWith("/suppliers") ||
    currentPath.startsWith("/users")
  ) resolvedRoute = "directory";
  else if (currentPath.startsWith("/history")) resolvedRoute = "history";
  else if (currentPath.startsWith("/terminal")) resolvedRoute = "terminal";

  const effectiveRoute = activeRoute || resolvedRoute;
  const visibleItems = NAV_ITEMS.filter((item) => item.permissionCheck(user));

  const handleNavClick = (item: NavItem) => {
    if (onNavigate) {
      onNavigate(item.id);
    }
    navigate(item.path);
  };

  const getInitials = (name: string): string => {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return name.slice(0, 2).toUpperCase() || "П";
  };

  return (
    <div className="flex flex-col md:flex-row min-h-screen md:h-screen w-full md:w-screen md:overflow-hidden bg-[#F8FAFC] text-[#0F172A]">
      {/* Mobile / ТСД Sticky Top Bar (< 768px) */}
      <header className="md:hidden sticky top-0 z-30 h-12 shrink-0 bg-white border-b border-slate-200 px-3.5 flex items-center justify-between select-none">
        <div
          className="flex items-center gap-2 cursor-pointer"
          onClick={() => {
            if (onNavigate) onNavigate("terminal");
            navigate("/terminal");
          }}
        >
          <div className="w-7 h-7 rounded-lg bg-[#DC2626] text-white flex items-center justify-center shadow-xs">
            <Warehouse className="h-3.5 w-3.5 text-white" strokeWidth={2} />
          </div>
          <span className="text-xs font-bold tracking-tight text-[#0F172A] leading-none">
            WMS <span className="text-[#DC2626]">CORE</span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div
            className="w-8 h-8 rounded-full bg-slate-100 text-slate-700 font-semibold text-xs flex items-center justify-center border border-slate-200"
            title={`${user.full_name}${user.store_name ? ` (${user.store_name})` : ""} • ${ROLE_LABELS[user.role]}`}
          >
            {getInitials(user.full_name)}
          </div>
          <button
            type="button"
            onClick={() => {
              logout();
              navigate("/login");
            }}
            title="Выйти из системы"
            className="h-9 w-9 flex items-center justify-center text-slate-500 hover:text-[#8B1D1D] rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
          >
            <LogOut className="h-4 w-4 stroke-[1.75]" />
          </button>
        </div>
      </header>

      {/* 1. Platrum Ultra-Slim Vertical Rail Sidebar (>= 768px) */}
      <aside className="hidden md:flex w-[78px] shrink-0 h-screen fixed left-0 top-0 z-30 bg-white border-r border-slate-200/80 flex-col items-center py-4 justify-between select-none shadow-[1px_0_4px_rgba(0,0,0,0.02)]">
        {/* Top: Logo & Nav items */}
        <div className="flex flex-col items-center w-full">
          {/* Brand Logo & Name (WMS CORE) */}
          <div
            className="flex flex-col items-center cursor-pointer group select-none"
            onClick={() => {
              if (onNavigate) onNavigate("terminal");
              navigate("/terminal");
            }}
            title="WMS Core — Складской учет"
          >
            <div className="w-8 h-8 rounded-lg bg-[#DC2626] text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform">
              <Warehouse className="h-4 w-4 text-white" strokeWidth={2} />
            </div>
            <div className="mt-1 flex items-center justify-center">
              <span className="text-[10px] font-bold tracking-tight text-[#0F172A] leading-tight">
                WMS <span className="text-[#DC2626]">CORE</span>
              </span>
            </div>
          </div>

          {/* Thin Divider */}
          <div className="w-10 border-b border-slate-100 my-2.5" />

          {/* Platrum Nav Items */}
          <nav className="w-full flex flex-col items-center gap-1">
            {visibleItems.map((item) => {
              const Icon = item.icon;
              const active = effectiveRoute === item.id;
              const showBadge = item.id === "pending" && pendingCount > 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavClick(item)}
                  className={cn(
                    "w-full py-2.5 px-1 flex flex-col items-center justify-center gap-1.5 cursor-pointer transition-colors relative group",
                    active
                      ? "text-[#8B1D1D] bg-[#FEF2F2]/60 font-semibold"
                      : "text-slate-500 hover:text-slate-900 hover:bg-slate-50/80 font-medium"
                  )}
                  title={item.label}
                >
                  {/* Left thin accent bar */}
                  {active && (
                    <div className="absolute left-0 top-1.5 bottom-1.5 w-[3.5px] bg-[#8B1D1D] rounded-r" />
                  )}

                  {/* Counter badge for pending items */}
                  {showBadge && (
                    <span className="absolute top-1 right-2 min-w-[17px] h-[17px] px-1 bg-[#8B1D1D] text-white text-[10px] font-bold rounded-full flex items-center justify-center leading-none shadow-xs animate-in zoom-in-50">
                      {pendingCount > 99 ? "99+" : pendingCount}
                    </span>
                  )}

                  <Icon
                    strokeWidth={1.5}
                    className={cn(
                      "h-5 w-5 transition-colors",
                      active ? "text-[#8B1D1D]" : "text-slate-500 group-hover:text-slate-900"
                    )}
                  />
                  <span className="text-[10px] font-medium tracking-tight leading-none text-center">
                    {item.label}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom: User avatar + Logout */}
        <div className="flex flex-col items-center gap-2 w-full px-2">
          {/* User initials circle */}
          <div
            className="w-9 h-9 rounded-full bg-slate-100 text-slate-700 font-semibold text-xs flex items-center justify-center border border-slate-200 cursor-pointer shadow-2xs hover:border-slate-300 transition-colors"
            title={`${user.full_name}${user.store_name ? ` (${user.store_name})` : ""} • ${ROLE_LABELS[user.role]}`}
          >
            {getInitials(user.full_name)}
          </div>

          <button
            type="button"
            onClick={() => {
              logout();
              navigate("/login");
            }}
            title="Выйти из системы"
            className="p-2 text-slate-400 hover:text-[#8B1D1D] rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
          >
            <LogOut className="h-4 w-4 stroke-[1.5]" />
          </button>
        </div>
      </aside>

      {/* 2. Main Content Viewport offset by pl-[78px] on desktop, full width + bottom pad on mobile */}
      <main className="flex-1 min-w-0 md:h-screen md:overflow-y-auto pl-0 md:pl-[78px] pb-24 md:pb-8 bg-[#F8FAFC]">
        <div key={location.pathname} className="p-3.5 sm:p-5 md:p-8 animate-page-enter">
          {children ?? <Outlet />}
        </div>
      </main>

      {/* Mobile / ТСД Fixed Bottom Navigation (< 768px) */}
      <nav
        aria-label="Мобильная навигация"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 h-16 bg-white border-t border-slate-200 flex items-center justify-around px-1 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_12px_rgba(0,0,0,0.04)] select-none"
      >
        {visibleItems.map((item) => {
          const Icon = item.icon;
          const active = effectiveRoute === item.id;
          const showBadge = item.id === "pending" && pendingCount > 0;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item)}
              className={cn(
                "flex-1 min-w-0 h-full flex flex-col items-center justify-center gap-0.5 relative px-0.5 cursor-pointer transition-colors",
                active ? "text-[#8B1D1D] font-semibold" : "text-slate-500 hover:text-slate-900 font-medium"
              )}
              title={item.label}
            >
              {active && (
                <div className="absolute top-0 inset-x-2 h-[3px] bg-[#8B1D1D] rounded-b" />
              )}
              <div className="relative">
                <Icon
                  strokeWidth={active ? 2 : 1.65}
                  className={cn("h-5 w-5", active ? "text-[#8B1D1D]" : "text-slate-500")}
                />
                {showBadge && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 bg-[#8B1D1D] text-white text-[9px] font-bold rounded-full flex items-center justify-center leading-none">
                    {pendingCount > 99 ? "99+" : pendingCount}
                  </span>
                )}
              </div>
              <span
                className={cn(
                  "leading-none text-center max-w-full",
                  visibleItems.length > 5
                    ? "text-[8.5px] tracking-[-0.04em]"
                    : "text-[10px] tracking-tight truncate"
                )}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
