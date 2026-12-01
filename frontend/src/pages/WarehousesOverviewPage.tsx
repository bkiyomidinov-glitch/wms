import { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Building2,
  MapPin,
  Package,
  RotateCw,
  Search,
  Warehouse,
  X,
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { apiRequest } from "@/lib/api";
import { cn, formatQty } from "@/lib/utils";
import type { StoreInventorySummary } from "@/types/api";

type SortOption = "stock_desc" | "stock_asc" | "name_asc" | "name_desc" | "items_desc";

export function WarehousesOverviewPage() {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortOption>("stock_desc");

  // Unified wide inline filters (no popup filter button)
  const [selectedStoreId, setSelectedStoreId] = useState<string>("ALL");
  const [selectedProductId, setSelectedProductId] = useState<string>("ALL");

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 6;

  // 1. Fetch stores inventory summary directly from unified passport kernel
  const {
    data: stores = [],
    isLoading: storesLoading,
    isRefetching,
    refetch,
  } = useQuery({
    queryKey: ["stores", "inventory-summary"],
    queryFn: () => apiRequest<StoreInventorySummary[]>("/api/v1/stores/inventory-summary"),
  });

  // Extract all unique products across all stores for filter
  const allProductsList = useMemo(() => {
    const map = new Map<string, { id: string; name: string; barcode: string }>();
    stores.forEach((st) => {
      st.products.forEach((p) => {
        if (!map.has(p.product_id)) {
          map.set(p.product_id, {
            id: p.product_id,
            name: p.name,
            barcode: p.barcode,
          });
        }
      });
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, "ru"));
  }, [stores]);

  // Network metrics
  const kpis = useMemo(() => {
    const totalStores = stores.length;
    const totalStock = stores.reduce((acc, s) => acc + (s.total_stock || 0), 0);
    const uniquePositionsCount = allProductsList.length;
    return { totalStores, totalStock, uniquePositionsCount };
  }, [stores, allProductsList]);

  // Filter & sort stores
  const filteredStores = useMemo(() => {
    return stores
      .filter((store) => {
        if (selectedStoreId !== "ALL" && store.id !== selectedStoreId) {
          return false;
        }

        if (selectedProductId !== "ALL") {
          const hasSelectedProd = store.products.some(
            (p) => p.product_id === selectedProductId && p.current_store_stock > 0
          );
          if (!hasSelectedProd) return false;
        }

        if (searchQuery.trim()) {
          const q = searchQuery.trim().toLowerCase();
          const matchStore =
            store.name.toLowerCase().includes(q) ||
            (store.code && store.code.toLowerCase().includes(q)) ||
            (store.address && store.address.toLowerCase().includes(q));

          const matchProduct = store.products.some(
            (p) =>
              p.name.toLowerCase().includes(q) ||
              p.barcode.includes(q) ||
              (p.sku && p.sku.toLowerCase().includes(q))
          );

          if (!matchStore && !matchProduct) return false;
        }

        return true;
      })
      .sort((a, b) => {
        switch (sortBy) {
          case "stock_desc":
            return (b.total_stock || 0) - (a.total_stock || 0);
          case "stock_asc":
            return (a.total_stock || 0) - (b.total_stock || 0);
          case "name_asc":
            return a.name.localeCompare(b.name, "ru");
          case "name_desc":
            return b.name.localeCompare(a.name, "ru");
          case "items_desc":
            return (b.products_count || 0) - (a.products_count || 0);
          default:
            return 0;
        }
      });
  }, [stores, selectedStoreId, selectedProductId, searchQuery, sortBy]);

  const paginatedStores = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredStores.slice(start, start + pageSize);
  }, [filteredStores, currentPage]);

  const activeFiltersCount =
    (selectedStoreId !== "ALL" ? 1 : 0) +
    (selectedProductId !== "ALL" ? 1 : 0) +
    (searchQuery.trim() ? 1 : 0);

  const resetFilters = () => {
    setSelectedStoreId("ALL");
    setSelectedProductId("ALL");
    setSearchQuery("");
    setCurrentPage(1);
  };

  return (
    <div className="space-y-6">
      {/* Page Title & Network KPIs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2.5">
            <Warehouse className="h-6 w-6 text-[#8B1D1D] stroke-[1.75]" />
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-slate-900">
              Склады компании
            </h1>
          </div>
          <p className="text-xs md:text-sm text-slate-500 mt-1">
            Сводный реестр производственных складов, актуальные остатки партий и детальный аудит ячеек
          </p>
        </div>

        {/* Network Metrics Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3 self-stretch lg:self-auto">
          <div className="bg-white border border-slate-200/90 rounded-xl px-3.5 sm:px-4 py-2.5 shadow-2xs flex items-center gap-2.5 sm:gap-3">
            <Building2 className="w-5 h-5 text-slate-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-[10px] uppercase font-bold text-slate-400 truncate">Складов в сети</div>
              <div className="text-sm md:text-base font-bold text-slate-900">
                {kpis.totalStores} <span className="text-xs font-normal text-slate-400">точек</span>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200/90 rounded-xl px-3.5 sm:px-4 py-2.5 shadow-2xs flex items-center gap-2.5 sm:gap-3">
            <Package className="w-5 h-5 text-blue-500 shrink-0" />
            <div className="min-w-0">
              <div className="text-[10px] uppercase font-bold text-slate-400 truncate">Товаров в обороте</div>
              <div className="text-sm md:text-base font-bold text-slate-900">
                {kpis.uniquePositionsCount} <span className="text-xs font-normal text-slate-400">поз.</span>
              </div>
            </div>
          </div>

          <div className="col-span-2 sm:col-span-1 bg-white border border-slate-200/90 rounded-xl px-3.5 sm:px-4 py-2.5 shadow-2xs flex items-center gap-2.5 sm:gap-3">
            <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
            <div className="min-w-0">
              <div className="text-[10px] uppercase font-bold text-slate-400 truncate">Общий остаток</div>
              <div className="text-sm md:text-base font-bold text-[#8B1D1D] font-mono">
                {formatQty(kpis.totalStock)} <span className="text-xs font-normal text-slate-400">ед.</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ONE Wide Unified Filter Panel (Zero extra modal filter button) */}
      <div className="w-full bg-white border border-slate-200/90 rounded-2xl p-3.5 sm:p-4 shadow-2xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 sm:gap-3 items-end">
          <div className="lg:col-span-4 space-y-1">
            <label className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Поиск
            </label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                placeholder="Поиск склада, адреса, товара или штрихкода..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full h-11 sm:h-10 pl-9 pr-8 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-hidden focus:border-[#8B1D1D]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setCurrentPage(1);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-0.5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="lg:col-span-3 space-y-1">
            <label className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Склад
            </label>
            <select
              value={selectedStoreId}
              onChange={(e) => {
                setSelectedStoreId(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full h-11 sm:h-10 px-3 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-700 focus:bg-white focus:outline-hidden focus:border-[#8B1D1D] cursor-pointer"
            >
              <option value="ALL">Все склады</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3 space-y-1">
            <label className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Товар в наличии
            </label>
            <select
              value={selectedProductId}
              onChange={(e) => {
                setSelectedProductId(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full h-11 sm:h-10 px-3 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-700 focus:bg-white focus:outline-hidden focus:border-[#8B1D1D] cursor-pointer"
            >
              <option value="ALL">Все товары</option>
              {allProductsList.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.barcode})
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2 flex items-center gap-1.5">
            <select
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as SortOption);
                setCurrentPage(1);
              }}
              className="flex-1 min-w-0 h-11 sm:h-10 px-2.5 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-700 focus:bg-white focus:outline-hidden focus:border-[#8B1D1D] cursor-pointer"
              title="Сортировка"
            >
              <option value="stock_desc">Остаток ↓</option>
              <option value="stock_asc">Остаток ↑</option>
              <option value="name_asc">А-Я</option>
              <option value="name_desc">Я-А</option>
              <option value="items_desc">Позиций ↓</option>
            </select>

            {activeFiltersCount > 0 && (
              <button
                type="button"
                onClick={resetFilters}
                className="h-11 sm:h-10 px-2.5 bg-red-50 border border-red-200 rounded-xl text-[#8B1D1D] hover:bg-red-100 cursor-pointer shrink-0"
                title="Сбросить фильтры"
              >
                <X className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => refetch()}
              disabled={storesLoading || isRefetching}
              className="h-11 w-11 sm:h-10 sm:w-10 flex items-center justify-center bg-white border border-slate-200 rounded-xl text-slate-500 hover:text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer shrink-0"
              title="Обновить данные"
            >
              <RotateCw className={cn("w-4 h-4", isRefetching && "animate-spin")} />
            </button>
          </div>
        </div>
      </div>

      {/* Warehouses Grid */}
      {storesLoading ? (
        <div className="p-16 text-center text-slate-400 text-sm">
          Загрузка складов и партий...
        </div>
      ) : filteredStores.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-slate-500 text-sm">
          Склады не найдены по текущим критериям поиска.
          {activeFiltersCount > 0 && (
            <div className="mt-3">
              <button
                type="button"
                onClick={resetFilters}
                className="text-xs font-semibold text-[#8B1D1D] hover:underline cursor-pointer"
              >
                Сбросить примененные фильтры
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {paginatedStores.map((store) => {
              const topProducts = store.products
                .filter((p) => p.current_store_stock > 0)
                .slice(0, 3);

              return (
                <div
                  key={store.id}
                  onClick={() => navigate(`/warehouses/${store.id}`)}
                  className="bg-white border border-slate-200/90 hover:border-[#8B1D1D]/50 rounded-2xl p-5 shadow-2xs hover:shadow-md transition-all cursor-pointer flex flex-col justify-between group relative select-none"
                >
                  <div className="space-y-3">
                    {/* Header: Name & Code */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1 flex-1 min-w-0">
                        <h3 className="text-base font-bold text-slate-900 group-hover:text-[#8B1D1D] transition-colors truncate">
                          {store.name}
                        </h3>
                        {store.address && (
                          <div className="flex items-center gap-1 text-xs text-slate-500">
                            <MapPin className="h-3 w-3 shrink-0 text-slate-400" />
                            <span className="truncate">{store.address}</span>
                          </div>
                        )}
                      </div>

                      {store.code && (
                        <span className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold bg-[#FEF2F2] text-[#8B1D1D] border border-red-100 shrink-0">
                          {store.code}
                        </span>
                      )}
                    </div>

                    {/* Stock Metrics */}
                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100">
                      <div className="bg-slate-50/70 rounded-lg p-2.5 border border-slate-100">
                        <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                          Позиций в наличии
                        </div>
                        <div className="text-base font-bold font-mono text-slate-800 mt-0.5">
                          {store.products_count}{" "}
                          <span className="text-xs font-normal text-slate-400">поз.</span>
                        </div>
                      </div>

                      <div className="bg-slate-50/70 rounded-lg p-2.5 border border-slate-100">
                        <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                          Общий остаток
                        </div>
                        <div className="text-base font-bold font-mono text-[#8B1D1D] mt-0.5">
                          {formatQty(store.total_stock)}{" "}
                          <span className="text-xs font-normal text-slate-400">ед.</span>
                        </div>
                      </div>
                    </div>

                    {/* Top Products Chips */}
                    {topProducts.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        <div className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                          Крупные остатки склада:
                        </div>
                        <div className="space-y-1">
                          {topProducts.map((p) => (
                            <div
                              key={p.product_id}
                              className="flex items-center justify-between text-xs py-0.5 px-2 rounded bg-slate-50 text-slate-700"
                            >
                              <span className="truncate max-w-[180px] font-medium">{p.name}</span>
                              <span className="font-mono font-semibold text-slate-900 shrink-0">
                                {formatQty(p.current_store_stock, p.base_unit_name)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Bottom Action */}
                  <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-medium text-[#8B1D1D] group-hover:text-[#651717]">
                    <span>Просмотреть остатки склада</span>
                    <ArrowRight className="h-4 w-4 transform group-hover:translate-x-1 transition-transform" />
                  </div>
                </div>
              );
            })}
          </div>

          {filteredStores.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
              <PaginationControls
                currentPage={currentPage}
                totalItems={filteredStores.length}
                pageSize={pageSize}
                onPageChange={setCurrentPage}
                itemName="складов"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
