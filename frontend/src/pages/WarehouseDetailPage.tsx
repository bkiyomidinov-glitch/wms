import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  ChevronDown,
  ChevronRight,
  Eye,
  FileText,
  Layers,
  MapPin,
  Package,
  RotateCw,
  Search,
  Send,
  User,
  Warehouse,
  X,
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { apiRequest } from "@/lib/api";
import { cn, formatProductionDate, formatQty } from "@/lib/utils";
import type { PassportRead, StorePassportInventorySummary } from "@/types/api";

interface WaybillBatchGroup {
  batchNumber: string;
  passports: PassportRead[];
  totalByUnit: string[];
  states: string[];
  latestDate: string;
  productNamesCount: number;
}

export function WarehouseDetailPage() {
  const { storeId } = useParams<{ storeId: string }>();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<"batches" | "products">("batches");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedWaybills, setExpandedWaybills] = useState<Record<string, boolean>>({});
  const [batchesPage, setBatchesPage] = useState(1);
  const [productsPage, setProductsPage] = useState(1);
  const batchesPageSize = 10;
  const productsPageSize = 12;

  const {
    data: summary,
    isLoading,
    isError,
    isRefetching,
    refetch,
  } = useQuery({
    queryKey: ["passports", "store-summary", storeId],
    queryFn: () =>
      apiRequest<StorePassportInventorySummary>(`/api/v1/passports/store/${storeId}/summary`),
    enabled: Boolean(storeId),
  });

  // Group all active store passports by waybill / batch_number
  const waybillGroups = useMemo<WaybillBatchGroup[]>(() => {
    if (!summary?.products) return [];

    const allPassports = summary.products.flatMap((prod) => prod.passports || []);
    const groupedMap = new Map<string, PassportRead[]>();

    for (const p of allPassports) {
      const key = (p.batch_number || "").trim() || "Без накладной";
      const arr = groupedMap.get(key);
      if (arr) {
        arr.push(p);
      } else {
        groupedMap.set(key, [p]);
      }
    }

    const groups: WaybillBatchGroup[] = [];
    for (const [batchNumber, items] of groupedMap.entries()) {
      const sortedItems = [...items].sort((a, b) =>
        a.passport_code.localeCompare(b.passport_code, "ru", { numeric: true })
      );

      const unitTotals = new Map<string, number>();
      const stateSet = new Set<string>();
      const prodIdSet = new Set<string>();
      let latestDate = "";

      for (const item of sortedItems) {
        const unit = item.unit_name || "кг";
        const val = Number(item.current_qty || 0);
        unitTotals.set(unit, Math.round(((unitTotals.get(unit) || 0) + val) * 1000) / 1000);
        if (item.current_state) stateSet.add(item.current_state);
        prodIdSet.add(item.product_id);
        if (item.production_date && item.production_date > latestDate) {
          latestDate = item.production_date;
        }
      }

      const totalByUnit = Array.from(unitTotals.entries()).map(([u, sum]) =>
        formatQty(sum, u)
      );

      groups.push({
        batchNumber,
        passports: sortedItems,
        totalByUnit,
        states: Array.from(stateSet),
        latestDate,
        productNamesCount: prodIdSet.size,
      });
    }

    return groups.sort((a, b) => {
      if (b.latestDate !== a.latestDate) {
        return b.latestDate.localeCompare(a.latestDate);
      }
      return b.batchNumber.localeCompare(a.batchNumber, "ru", { numeric: true });
    });
  }, [summary]);

  const filteredWaybillGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return waybillGroups;
    return waybillGroups.filter((group) => {
      if (group.batchNumber.toLowerCase().includes(q)) return true;
      return group.passports.some(
        (p) =>
          p.passport_code.toLowerCase().includes(q) ||
          p.product_name.toLowerCase().includes(q) ||
          (p.product_barcode && p.product_barcode.toLowerCase().includes(q)) ||
          (p.current_state && p.current_state.toLowerCase().includes(q)) ||
          (p.current_storage_responsible &&
            p.current_storage_responsible.toLowerCase().includes(q))
      );
    });
  }, [waybillGroups, searchQuery]);

  const paginatedWaybills = useMemo(() => {
    const safePage = Math.min(
      batchesPage,
      Math.max(1, Math.ceil(filteredWaybillGroups.length / batchesPageSize))
    );
    const start = (safePage - 1) * batchesPageSize;
    return filteredWaybillGroups.slice(start, start + batchesPageSize);
  }, [filteredWaybillGroups, batchesPage]);

  const filteredProducts = useMemo(() => {
    if (!summary?.products) return [];
    const q = searchQuery.trim().toLowerCase();
    return summary.products
      .filter((p) => {
        if (!q) return true;
        return (
          p.product_name.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q) ||
          (p.sku && p.sku.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => Number(b.total_qty) - Number(a.total_qty));
  }, [summary, searchQuery]);

  const paginatedProducts = useMemo(() => {
    const safePage = Math.min(
      productsPage,
      Math.max(1, Math.ceil(filteredProducts.length / productsPageSize))
    );
    const start = (safePage - 1) * productsPageSize;
    return filteredProducts.slice(start, start + productsPageSize);
  }, [filteredProducts, productsPage]);

  const toggleWaybill = (batchNumber: string) => {
    setExpandedWaybills((prev) => ({
      ...prev,
      [batchNumber]: !prev[batchNumber],
    }));
  };

  const handleDispatchWaybill = (group: WaybillBatchGroup) => {
    if (!summary) return;
    navigate(
      `/warehouses/${summary.store_id}/dispatch?batch=${encodeURIComponent(group.batchNumber)}`,
      {
        state: {
          waybillBatchNumber: group.batchNumber,
          waybillPassports: group.passports,
          storeName: summary.store_name,
          storeCode: summary.store_code,
        },
      }
    );
  };

  const handleDispatchSingleBatch = (p: PassportRead, batchNumber: string) => {
    if (!summary) return;
    navigate(
      `/warehouses/${summary.store_id}/dispatch?passport=${encodeURIComponent(p.passport_code)}`,
      {
        state: {
          singlePassport: p,
          waybillBatchNumber: batchNumber,
          storeName: summary.store_name,
          storeCode: summary.store_code,
        },
      }
    );
  };

  if (isLoading) {
    return (
      <div className="p-16 text-center text-slate-400 text-sm">
        Загрузка данных склада...
      </div>
    );
  }

  if (isError || !summary) {
    return (
      <div className="max-w-3xl mx-auto space-y-4">
        <button
          type="button"
          onClick={() => navigate("/warehouses")}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Назад к складам</span>
        </button>
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-rose-600">
          Склад не найден или доступ к нему ограничен
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-6xl mx-auto">
      {/* Breadcrumbs & Back Button */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex items-center gap-1.5 text-xs text-slate-500">
          <Link to="/warehouses" className="hover:text-[#8B1D1D] font-medium transition-colors">
            Склады
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          <span className="font-semibold text-slate-900">{summary.store_name}</span>
        </nav>

        <button
          type="button"
          onClick={() => navigate("/warehouses")}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer shadow-2xs"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Назад</span>
        </button>
      </div>

      {/* Store Header & KPIs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <Warehouse className="h-6 w-6 text-[#8B1D1D] stroke-[1.75]" />
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-slate-900">
              {summary.store_name}
            </h1>
            {summary.store_code && (
              <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-red-50 text-[#8B1D1D] border border-red-100">
                {summary.store_code}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-500 mt-1">
            <MapPin className="w-3.5 h-3.5 text-slate-400" />
            <span>Остатки по накладным (партиям) и номенклатуре продукции на складе</span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 shadow-2xs">
            <div className="text-[10px] text-slate-400 uppercase font-bold">Позиций</div>
            <div className="text-base font-bold text-slate-900 font-mono">
              {summary.products_count}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 shadow-2xs">
            <div className="text-[10px] text-slate-400 uppercase font-bold">Общий остаток</div>
            <div className="text-base font-bold text-[#8B1D1D] font-mono">
              {formatQty(summary.total_stock)} <span className="text-xs font-normal text-slate-400">ед.</span>
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 shadow-2xs">
            <div className="text-[10px] text-slate-400 uppercase font-bold">Партий / Накладных</div>
            <div className="text-base font-bold text-slate-900 font-mono">
              {summary.passports_count} / {waybillGroups.length}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 shadow-2xs">
            <div className="text-[10px] text-slate-400 uppercase font-bold">Ожидает приемки</div>
            <div className="text-base font-bold text-amber-600 font-mono">
              {summary.in_transit_incoming_count}
            </div>
          </div>
        </div>
      </div>

      {/* 2 Tabs: Партии (Накладные) vs Продукты */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex p-1 bg-slate-100 border border-slate-200 rounded-xl self-start">
          <button
            type="button"
            onClick={() => setActiveTab("batches")}
            className={cn(
              "h-9 px-4 rounded-lg text-xs sm:text-sm font-bold flex items-center gap-2 transition-all cursor-pointer",
              activeTab === "batches"
                ? "bg-white text-[#8B1D1D] shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            )}
          >
            <Layers className="w-4 h-4 shrink-0" />
            <span>Партии</span>
            <span
              className={cn(
                "px-2 py-0.5 rounded-full text-[11px] font-mono font-bold",
                activeTab === "batches"
                  ? "bg-red-50 text-[#8B1D1D]"
                  : "bg-slate-200/70 text-slate-600"
              )}
            >
              {filteredWaybillGroups.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("products")}
            className={cn(
              "h-9 px-4 rounded-lg text-xs sm:text-sm font-bold flex items-center gap-2 transition-all cursor-pointer",
              activeTab === "products"
                ? "bg-white text-[#8B1D1D] shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            )}
          >
            <Package className="w-4 h-4 shrink-0" />
            <span>Продукты</span>
            <span
              className={cn(
                "px-2 py-0.5 rounded-full text-[11px] font-mono font-bold",
                activeTab === "products"
                  ? "bg-red-50 text-[#8B1D1D]"
                  : "bg-slate-200/70 text-slate-600"
              )}
            >
              {filteredProducts.length}
            </span>
          </button>
        </div>

        {/* Search & Refresh Toolbar */}
        <div className="flex items-center gap-2.5 flex-1 sm:max-w-md">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              placeholder={
                activeTab === "batches"
                  ? "Поиск по накладной, партии №, товару..."
                  : "Поиск товара по названию или штрихкоду..."
              }
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setBatchesPage(1);
                setProductsPage(1);
              }}
              className="w-full h-11 sm:h-10 pl-9 pr-8 text-base md:text-sm bg-white border border-slate-200 rounded-xl focus:outline-hidden focus:border-[#8B1D1D] shadow-2xs"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setBatchesPage(1);
                  setProductsPage(1);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer p-0.5"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => refetch()}
            disabled={isRefetching}
            className="h-11 w-11 sm:h-10 sm:w-10 flex items-center justify-center bg-white border border-slate-200 rounded-xl text-slate-500 hover:text-slate-800 hover:bg-slate-50 transition-colors shadow-2xs cursor-pointer shrink-0"
            title="Обновить"
          >
            <RotateCw className={cn("w-4 h-4", isRefetching && "animate-spin")} />
          </button>
        </div>
      </div>

      {/* TAB 1 CONTENT: ПАРТИИ (ГРУППИРОВКА ПО НАКЛАДНЫМ) */}
      {activeTab === "batches" ? (
        filteredWaybillGroups.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-10 sm:p-12 text-center space-y-2">
            <Layers className="w-8 h-8 mx-auto text-slate-300" />
            <div className="text-sm font-semibold text-slate-700">
              {searchQuery
                ? `Накладные и партии по запросу «${searchQuery}» не найдены`
                : "На этом складе пока нет активных партий"}
            </div>
            <div className="text-xs text-slate-400">
              Примите товар через «Терминал» или вкладку «Ожидает»
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {paginatedWaybills.map((group) => {
              const isExpanded = Boolean(expandedWaybills[group.batchNumber]);
              return (
                <div
                  key={group.batchNumber}
                  className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs transition-all"
                >
                  {/* Waybill Card Header */}
                  <div
                    onClick={() => toggleWaybill(group.batchNumber)}
                    className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors cursor-pointer"
                  >
                    <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                      <div className="w-8 h-8 rounded-lg bg-red-50 text-[#8B1D1D] flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4" />
                        ) : (
                          <ChevronRight className="w-4 h-4" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="inline-flex items-center gap-1.5 font-mono font-extrabold text-sm sm:text-base text-slate-900">
                            <FileText className="w-4 h-4 text-[#8B1D1D] shrink-0" />
                            <span>{group.batchNumber}</span>
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                            {group.passports.length} парт. • {group.productNamesCount} товар.
                          </span>
                          {group.latestDate && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                              <Calendar className="w-3 h-3" />
                              {formatProductionDate(group.latestDate)}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 flex-wrap text-xs text-slate-600">
                          <span className="font-mono font-bold text-[#8B1D1D]">
                            Итого: {group.totalByUnit.join(" + ")}
                          </span>
                          {group.states.length > 0 && (
                            <span className="text-slate-400">
                              • {group.states.join(", ")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right Side Quick Actions */}
                    <div className="flex items-center justify-end gap-2 shrink-0 pl-11 sm:pl-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/waybills/${encodeURIComponent(group.batchNumber)}`);
                        }}
                        className="h-9 sm:h-10 px-3 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs sm:text-sm font-semibold flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
                        title="Открыть паспорт накладной"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Паспорт</span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDispatchWaybill(group);
                        }}
                        className="h-9 sm:h-10 px-3.5 sm:px-4 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white text-xs sm:text-sm font-bold flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
                        title="Отправить все позиции этой накладной через терминал"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Отправить</span>
                      </button>
                    </div>
                  </div>

                  {/* Expanded Products & Passports Inside Waybill */}
                  {isExpanded && (
                    <div className="border-t border-slate-200 bg-slate-50/50">
                      {/* Mobile Inner Cards (< 768px) */}
                      <div className="md:hidden divide-y divide-slate-200/80">
                        {group.passports.map((p) => (
                          <div key={p.id} className="p-3.5 space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    navigate(`/passports/${encodeURIComponent(p.passport_code)}`)
                                  }
                                  className="font-mono font-bold text-sm text-[#8B1D1D] hover:underline cursor-pointer"
                                >
                                  Партия № {p.passport_code}
                                </button>
                                <div className="text-sm font-semibold text-slate-900 break-words mt-0.5">
                                  {p.product_name}
                                </div>
                                <div className="text-[11px] font-mono text-slate-500">
                                  ШК: {p.product_barcode}
                                </div>
                              </div>
                              <div className="text-right shrink-0">
                                <div className="font-mono font-bold text-sm text-slate-900">
                                  {formatQty(p.current_qty, p.unit_name)}
                                </div>
                                <span className="inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-semibold bg-white border border-slate-200 text-slate-700">
                                  {p.current_state}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/70">
                              <span className="text-[11px] text-slate-500 truncate flex items-center gap-1">
                                <User className="w-3 h-3 shrink-0" />
                                {p.current_storage_responsible}
                              </span>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    navigate(`/passports/${encodeURIComponent(p.passport_code)}`)
                                  }
                                  className="h-8 px-2.5 rounded-lg bg-white border border-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>Паспорт</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDispatchSingleBatch(p, group.batchNumber)
                                  }
                                  className="h-8 px-2.5 rounded-lg bg-[#8B1D1D]/10 text-[#8B1D1D] hover:bg-[#8B1D1D]/15 text-xs font-bold flex items-center gap-1 cursor-pointer"
                                >
                                  <Send className="w-3 h-3" />
                                  <span>Отправить</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Desktop Inner Table (>= 768px) */}
                      <div className="hidden md:block overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-100/80 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                            <tr>
                              <th className="px-4 py-2.5">Партия №</th>
                              <th className="px-4 py-2.5">Продукция</th>
                              <th className="px-4 py-2.5">Состояние</th>
                              <th className="px-4 py-2.5 text-right">Остаток</th>
                              <th className="px-4 py-2.5">Ответственный</th>
                              <th className="px-4 py-2.5 text-right">Действия</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200/70 bg-white">
                            {group.passports.map((p) => (
                              <tr key={p.id} className="hover:bg-slate-50/70 transition-colors">
                                <td className="px-4 py-2.5 whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      navigate(`/passports/${encodeURIComponent(p.passport_code)}`)
                                    }
                                    className="font-mono font-bold text-[#8B1D1D] hover:underline cursor-pointer"
                                  >
                                    № {p.passport_code}
                                  </button>
                                </td>
                                <td className="px-4 py-2.5">
                                  <div className="font-semibold text-slate-900">
                                    {p.product_name}
                                  </div>
                                  <div className="text-[11px] font-mono text-slate-400">
                                    ШК: {p.product_barcode}
                                  </div>
                                </td>
                                <td className="px-4 py-2.5 whitespace-nowrap">
                                  <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[11px] font-semibold text-slate-700">
                                    {p.current_state}
                                  </span>
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                                  {formatQty(p.current_qty, p.unit_name)}
                                </td>
                                <td className="px-4 py-2.5 text-slate-600">
                                  {p.current_storage_responsible}
                                </td>
                                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        navigate(
                                          `/passports/${encodeURIComponent(p.passport_code)}`
                                        )
                                      }
                                      className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1"
                                    >
                                      <Eye className="w-3 h-3" />
                                      <span>Паспорт</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleDispatchSingleBatch(p, group.batchNumber)
                                      }
                                      className="h-7 px-2.5 rounded-lg bg-[#8B1D1D]/10 hover:bg-[#8B1D1D]/15 text-[#8B1D1D] text-[11px] font-bold cursor-pointer inline-flex items-center gap-1"
                                    >
                                      <Send className="w-3 h-3" />
                                      <span>Отправить</span>
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
              <PaginationControls
                currentPage={Math.min(
                  batchesPage,
                  Math.max(1, Math.ceil(filteredWaybillGroups.length / batchesPageSize))
                )}
                totalItems={filteredWaybillGroups.length}
                pageSize={batchesPageSize}
                onPageChange={setBatchesPage}
                itemName="накладных"
              />
            </div>
          </div>
        )
      ) : /* TAB 2 CONTENT: ПРОДУКТЫ */ filteredProducts.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 sm:p-12 text-center space-y-2">
          <Package className="w-8 h-8 mx-auto text-slate-300" />
          <div className="text-sm font-semibold text-slate-700">
            На этом складе пока нет активных остатков
          </div>
          <div className="text-xs text-slate-400">
            Примите входящую партию во вкладке «Ожидает» или через «Терминал»
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Mobile Cards (< 768px) */}
          <div className="md:hidden space-y-2.5">
            {paginatedProducts.map((p) => (
              <div
                key={p.product_id}
                onClick={() => navigate(`/warehouses/${storeId}/products/${p.product_id}`)}
                className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs space-y-2.5 active:bg-slate-50 cursor-pointer"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-slate-900 break-words">
                      {p.product_name}
                    </div>
                    <div className="text-xs font-mono text-slate-500 mt-0.5">
                      ШК: {p.barcode}
                    </div>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700 shrink-0">
                    {p.passports_count} парт.
                  </span>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                  <div className="font-mono font-extrabold text-base text-[#8B1D1D]">
                    {formatQty(p.total_qty, p.unit_name)}
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-[#8B1D1D]">
                    <span>Партии</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table (>= 768px) */}
          <div className="hidden md:block bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
            <table className="w-full text-left text-xs md:text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold text-xs">
                <tr>
                  <th className="px-5 py-3.5">Штрихкод</th>
                  <th className="px-5 py-3.5">Наименование товара</th>
                  <th className="px-5 py-3.5 text-right">Остаток на складе</th>
                  <th className="px-5 py-3.5 text-center">Партий</th>
                  <th className="px-5 py-3.5 text-right">Переход</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedProducts.map((p) => (
                  <tr
                    key={p.product_id}
                    onClick={() =>
                      navigate(`/warehouses/${storeId}/products/${p.product_id}`)
                    }
                    className="hover:bg-slate-50/80 transition-colors cursor-pointer group"
                  >
                    <td className="px-5 py-3.5 font-mono text-slate-500 text-xs">
                      {p.barcode}
                    </td>
                    <td className="px-5 py-3.5 font-semibold text-slate-900 group-hover:text-[#8B1D1D] transition-colors">
                      {p.product_name}
                    </td>
                    <td className="px-5 py-3.5 text-right font-mono font-bold text-[#8B1D1D]">
                      {formatQty(p.total_qty, p.unit_name)}
                    </td>
                    <td className="px-5 py-3.5 text-center">
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700">
                        {p.passports_count}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#8B1D1D] group-hover:underline">
                        <span>Партии</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
            <PaginationControls
              currentPage={Math.min(
                productsPage,
                Math.max(1, Math.ceil(filteredProducts.length / productsPageSize))
              )}
              totalItems={filteredProducts.length}
              pageSize={productsPageSize}
              onPageChange={setProductsPage}
              itemName="позиций"
            />
          </div>
        </div>
      )}
    </div>
  );
}
