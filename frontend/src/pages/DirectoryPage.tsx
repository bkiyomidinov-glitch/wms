import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Building2, Package, Truck, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { ProductsCatalogPage } from "@/pages/ProductsCatalogPage";
import { StoresPage } from "@/pages/StoresPage";
import { SuppliersPage } from "@/pages/SuppliersPage";
import { UsersPage } from "@/pages/UsersPage";

export type DirectoryTab = "products" | "stores" | "suppliers" | "users";

interface DirectoryPageProps {
  initialTab?: DirectoryTab;
}

export function DirectoryPage({ initialTab = "products" }: DirectoryPageProps) {
  const location = useLocation();
  const navigate = useNavigate();

  const getTabFromUrl = (): DirectoryTab => {
    const path = location.pathname.toLowerCase();
    if (path.includes("/stores")) return "stores";
    if (path.includes("/suppliers")) return "suppliers";
    if (path.includes("/users")) return "users";
    if (path.includes("/products")) return "products";
    return initialTab;
  };

  const [activeTab, setActiveTab] = useState<DirectoryTab>(getTabFromUrl);

  useEffect(() => {
    setActiveTab(getTabFromUrl());
  }, [location.pathname, initialTab]);

  const handleTabChange = (tab: DirectoryTab) => {
    setActiveTab(tab);
    navigate(`/directory/${tab}`, { replace: true });
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Centered Top Platrum Tabs */}
      <div className="sticky top-12 md:top-0 z-20 bg-white border-b border-slate-200/80 -mx-3.5 sm:-mx-5 md:-mx-8 -mt-3.5 sm:-mt-5 md:-mt-8 px-3.5 sm:px-5 md:px-8 mb-5 sm:mb-6 shadow-2xs overflow-x-auto">
        <div className="grid grid-cols-4 sm:flex sm:items-center sm:justify-center gap-0.5 sm:gap-4 max-w-4xl mx-auto">
          <button
            type="button"
            onClick={() => handleTabChange("products")}
            className={cn(
              "px-1 sm:px-5 py-2.5 sm:py-3.5 text-[11px] sm:text-sm font-medium transition-all relative flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 cursor-pointer select-none whitespace-nowrap min-w-0",
              activeTab === "products"
                ? "text-[#8B1D1D] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-[#8B1D1D]"
                : "text-slate-500 hover:text-slate-800 hover:bg-slate-50/50"
            )}
          >
            <Package className="h-4 w-4 stroke-[1.5] shrink-0" />
            <span className="truncate max-w-full">Товары</span>
          </button>

          <button
            type="button"
            onClick={() => handleTabChange("stores")}
            className={cn(
              "px-1 sm:px-5 py-2.5 sm:py-3.5 text-[11px] sm:text-sm font-medium transition-all relative flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 cursor-pointer select-none whitespace-nowrap min-w-0",
              activeTab === "stores"
                ? "text-[#8B1D1D] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-[#8B1D1D]"
                : "text-slate-500 hover:text-slate-800 hover:bg-slate-50/50"
            )}
          >
            <Building2 className="h-4 w-4 stroke-[1.5] shrink-0" />
            <span className="truncate max-w-full">Склады</span>
          </button>

          <button
            type="button"
            onClick={() => handleTabChange("suppliers")}
            className={cn(
              "px-1 sm:px-5 py-2.5 sm:py-3.5 text-[11px] sm:text-sm font-medium transition-all relative flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 cursor-pointer select-none whitespace-nowrap min-w-0",
              activeTab === "suppliers"
                ? "text-[#8B1D1D] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-[#8B1D1D]"
                : "text-slate-500 hover:text-slate-800 hover:bg-slate-50/50"
            )}
          >
            <Truck className="h-4 w-4 stroke-[1.5] shrink-0" />
            <span className="truncate max-w-full">Поставщики</span>
          </button>

          <button
            type="button"
            onClick={() => handleTabChange("users")}
            className={cn(
              "px-1 sm:px-5 py-2.5 sm:py-3.5 text-[11px] sm:text-sm font-medium transition-all relative flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 cursor-pointer select-none whitespace-nowrap min-w-0",
              activeTab === "users"
                ? "text-[#8B1D1D] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-[#8B1D1D]"
                : "text-slate-500 hover:text-slate-800 hover:bg-slate-50/50"
            )}
          >
            <Users className="h-4 w-4 stroke-[1.5] shrink-0" />
            <span className="truncate max-w-full">Сотрудники</span>
          </button>
        </div>
      </div>

      {/* Tab Content */}
      <div className="animate-page-enter">
        {activeTab === "products" && <ProductsCatalogPage />}
        {activeTab === "stores" && <StoresPage />}
        {activeTab === "suppliers" && <SuppliersPage />}
        {activeTab === "users" && <UsersPage />}
      </div>
    </div>
  );
}
