import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Building2, Package, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { ProductsCatalogPage } from "@/pages/ProductsCatalogPage";
import { StoresPage } from "@/pages/StoresPage";
import { UsersPage } from "@/pages/UsersPage";

export type DirectoryTab = "products" | "stores" | "users";

interface DirectoryPageProps {
  initialTab?: DirectoryTab;
}

export function DirectoryPage({ initialTab = "products" }: DirectoryPageProps) {
  const location = useLocation();
  const navigate = useNavigate();

  const getTabFromUrl = (): DirectoryTab => {
    const path = location.pathname.toLowerCase();
    if (path.includes("/stores")) return "stores";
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
        <div className="flex items-center justify-start sm:justify-center gap-1 sm:gap-4 max-w-4xl mx-auto">
          <button
            type="button"
            onClick={() => handleTabChange("products")}
            className={cn(
              "flex-1 sm:flex-none justify-center px-3 sm:px-5 py-3 sm:py-3.5 text-xs sm:text-sm font-medium transition-all relative flex items-center gap-1.5 sm:gap-2 cursor-pointer select-none whitespace-nowrap",
              activeTab === "products"
                ? "text-[#8B1D1D] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-[#8B1D1D]"
                : "text-slate-500 hover:text-slate-800 hover:bg-slate-50/50"
            )}
          >
            <Package className="h-4 w-4 stroke-[1.5] shrink-0" />
            <span>Товары</span>
          </button>

          <button
            type="button"
            onClick={() => handleTabChange("stores")}
            className={cn(
              "flex-1 sm:flex-none justify-center px-3 sm:px-5 py-3 sm:py-3.5 text-xs sm:text-sm font-medium transition-all relative flex items-center gap-1.5 sm:gap-2 cursor-pointer select-none whitespace-nowrap",
              activeTab === "stores"
                ? "text-[#8B1D1D] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-[#8B1D1D]"
                : "text-slate-500 hover:text-slate-800 hover:bg-slate-50/50"
            )}
          >
            <Building2 className="h-4 w-4 stroke-[1.5] shrink-0" />
            <span>Склады</span>
          </button>

          <button
            type="button"
            onClick={() => handleTabChange("users")}
            className={cn(
              "flex-1 sm:flex-none justify-center px-3 sm:px-5 py-3 sm:py-3.5 text-xs sm:text-sm font-medium transition-all relative flex items-center gap-1.5 sm:gap-2 cursor-pointer select-none whitespace-nowrap",
              activeTab === "users"
                ? "text-[#8B1D1D] font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-[#8B1D1D]"
                : "text-slate-500 hover:text-slate-800 hover:bg-slate-50/50"
            )}
          >
            <Users className="h-4 w-4 stroke-[1.5] shrink-0" />
            <span>Сотрудники</span>
          </button>
        </div>
      </div>

      {/* Tab Content */}
      <div className="animate-page-enter">
        {activeTab === "products" && <ProductsCatalogPage />}
        {activeTab === "stores" && <StoresPage />}
        {activeTab === "users" && <UsersPage />}
      </div>
    </div>
  );
}
