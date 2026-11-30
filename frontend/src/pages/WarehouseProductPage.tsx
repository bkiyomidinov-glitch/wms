import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronRight,
  Clock,
  FileText,
  Package,
  RotateCw,
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { apiRequest } from "@/lib/api";
import {
  cn,
  formatDushanbeDateTime,
  formatProductionDate,
  formatQty,
} from "@/lib/utils";
import type { PassportRead, Product, Store } from "@/types/api";

const EVENT_TYPE_LABELS: Record<string, string> = {
  INITIAL_RECEIPT: "Приемка товара",
  DISPATCH: "Отправка на склад",
  ACCEPT_RECEIPT: "Приемка на складе",
  SPLIT_OUT: "Отделение веса",
  PROCESSING_CONSUME: "Списание в обвалку",
  PROCESSING_PRODUCE: "Выпуск готовой продукции",
  SHIPMENT: "Отгрузка покупателю",
};

export function WarehouseProductPage() {
  const { storeId, productId } = useParams<{ storeId: string; productId: string }>();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<"passports" | "history">("passports");
  const [passportsPage, setPassportsPage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const passportsPageSize = 12;
  const historyPageSize = 15;

  const { data: store } = useQuery({
    queryKey: ["store", storeId],
    queryFn: () => apiRequest<Store>(`/api/v1/stores/${storeId}`),
    enabled: Boolean(storeId),
  });

  const { data: product } = useQuery({
    queryKey: ["product", productId],
    queryFn: () => apiRequest<Product>(`/api/v1/products/${productId}`),
    enabled: Boolean(productId),
  });

  const {
    data: passports = [],
    isLoading: passportsLoading,
    isRefetching,
    refetch,
  } = useQuery({
    queryKey: ["store-product-passports", storeId, productId],
    queryFn: () =>
      apiRequest<PassportRead[]>(
        `/api/v1/stores/${storeId}/products/${productId}/passports`
      ),
    enabled: Boolean(storeId) && Boolean(productId),
  });

  const { data: allMovements = [], isLoading: movementsLoading } = useQuery<any[]>({
    queryKey: ["movements-feed", storeId, productId],
    queryFn: () =>
      apiRequest<any[]>(`/api/v1/passports/movements-feed?store_id=${storeId}&limit=500`),
    enabled: Boolean(storeId),
  });

  const productMovements = useMemo(() => {
    return allMovements.filter(
      (m) =>
        (productId && m.product_id === productId) ||
        (product?.name && m.product_name === product.name) ||
        (product?.barcode && m.barcode && String(m.barcode).includes(product.barcode))
    );
  }, [allMovements, productId, product]);

  const paginatedPassports = useMemo(() => {
    const start = (passportsPage - 1) * passportsPageSize;
    return passports.slice(start, start + passportsPageSize);
  }, [passports, passportsPage]);

  const paginatedMovements = useMemo(() => {
    const start = (historyPage - 1) * historyPageSize;
    return productMovements.slice(start, start + historyPageSize);
  }, [productMovements, historyPage]);

  const totalStock = useMemo(() => {
    return passports.reduce((sum, p) => sum + Number(p.current_qty || 0), 0);
  }, [passports]);

  const unitName = product?.base_unit?.name || passports[0]?.unit_name || "кг";

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Breadcrumbs & Back Button */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex items-center gap-1.5 text-xs text-slate-500 flex-wrap">
          <Link to="/warehouses" className="hover:text-[#8B1D1D] font-medium transition-colors">
            Склады
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          <Link
            to={`/warehouses/${storeId}`}
            className="hover:text-[#8B1D1D] font-medium transition-colors"
          >
            {store?.name || "Склад"}
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          <span className="font-semibold text-slate-900">
            {product?.name || "Товар"}
          </span>
        </nav>

        <button
          type="button"
          onClick={() => navigate(`/warehouses/${storeId}`)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer shadow-2xs"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Назад</span>
        </button>
      </div>

      {/* Product Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2">
            {store?.code && (
              <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-red-50 text-[#8B1D1D] border border-red-100">
                {store.code}
              </span>
            )}
            <span className="text-xs text-slate-500 font-medium">{store?.name}</span>
          </div>
          <h1 className="text-xl md:text-2xl font-bold tracking-tight text-slate-900 mt-1">
            {product?.name || "Загрузка..."}
          </h1>
          {product?.barcode && (
            <p className="text-xs text-slate-500 font-mono mt-0.5">
              Штрихкод: {product.barcode}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-3 w-full sm:w-auto">
          <div className="bg-white border border-slate-200 rounded-xl px-4 sm:px-5 py-2.5 shadow-2xs text-left sm:text-right flex-1 sm:flex-none">
            <div className="text-[10px] text-slate-400 uppercase font-bold">
              Общий остаток на складе
            </div>
            <div className="text-xl font-bold font-mono text-[#8B1D1D]">
              {formatQty(totalStock, unitName)}
            </div>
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

      {/* 2 Clean Tabs: Партии на складе & История движений */}
      <div className="flex items-center border-b border-slate-200 gap-4 sm:gap-6 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab("passports")}
          className={cn(
            "pb-3 text-xs md:text-sm font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0",
            activeTab === "passports"
              ? "border-[#8B1D1D] text-[#8B1D1D]"
              : "border-transparent text-slate-500 hover:text-slate-900"
          )}
        >
          <Package className="w-4 h-4" />
          <span>Партии ({passports.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("history")}
          className={cn(
            "pb-3 text-xs md:text-sm font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0",
            activeTab === "history"
              ? "border-[#8B1D1D] text-[#8B1D1D]"
              : "border-transparent text-slate-500 hover:text-slate-900"
          )}
        >
          <Clock className="w-4 h-4" />
          <span>История ({productMovements.length})</span>
        </button>
      </div>

      {/* Tab Content */}
      {activeTab === "passports" ? (
        passportsLoading ? (
          <div className="p-12 text-center text-slate-400 text-sm">
            Загрузка партий...
          </div>
        ) : passports.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-slate-500 text-sm">
            На этом складе нет активных партий данного товара
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {paginatedPassports.map((p) => (
              <div
                key={p.id}
                onClick={() => navigate(`/passports/${encodeURIComponent(p.passport_code)}`)}
                className="p-5 rounded-2xl border border-slate-200/90 bg-white hover:border-[#8B1D1D]/50 hover:shadow-md transition-all shadow-2xs space-y-3 cursor-pointer group"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold font-mono px-2.5 py-1 rounded bg-slate-100 text-slate-800 group-hover:bg-[#8B1D1D] group-hover:text-white transition-colors">
                    Партия № {p.passport_code}
                  </span>
                  <span className="text-base font-bold text-[#8B1D1D] font-mono">
                    {formatQty(p.current_qty, p.unit_name || unitName)}
                  </span>
                </div>

                <div className="space-y-1.5 text-xs text-slate-600 pt-1 border-t border-slate-100">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Состояние:</span>
                    <span className="font-semibold text-slate-800">{p.current_state}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Дата изготовления:</span>
                    <span className="font-mono text-slate-800">
                      {formatProductionDate(p.production_date)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Ответственный:</span>
                    <span className="font-medium text-slate-800 truncate max-w-[160px]">
                      {p.current_storage_responsible}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Партия поставщика:</span>
                    <span className="font-mono text-slate-700">{p.batch_number}</span>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100 flex items-center justify-center gap-1.5 text-xs font-semibold text-[#8B1D1D]">
                  <FileText className="w-3.5 h-3.5" />
                  <span>Открыть паспорт партии</span>
                </div>
              </div>
            ))}
            </div>
            {passports.length > passportsPageSize && (
              <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
                <PaginationControls
                  currentPage={passportsPage}
                  totalItems={passports.length}
                  pageSize={passportsPageSize}
                  onPageChange={setPassportsPage}
                  itemName="партий"
                />
              </div>
            )}
          </div>
        )
      ) : movementsLoading ? (
        <div className="p-12 text-center text-slate-400 text-sm">
          Загрузка истории...
        </div>
      ) : productMovements.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-slate-500 text-sm">
          По этому товару на данном складе еще нет движений
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100 shadow-2xs overflow-hidden">
          {paginatedMovements.map((m) => (
            <div
              key={m.id}
              onClick={() =>
                m.passport_code &&
                navigate(`/passports/${encodeURIComponent(m.passport_code)}`)
              }
              className="px-5 py-3.5 hover:bg-slate-50/80 transition-colors flex flex-col sm:flex-row sm:items-center justify-between text-xs gap-3 cursor-pointer"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono font-bold text-[#8B1D1D]">
                    № {m.passport_code}
                  </span>
                  <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                    {EVENT_TYPE_LABELS[m.event_type] || m.event_type}
                  </span>
                  <span className="text-slate-400 text-[11px]">
                    {formatDushanbeDateTime(m.registered_at)}
                  </span>
                </div>
                <p className="text-slate-600 truncate">
                  {m.notes || `${m.from_location_name} → ${m.to_location_name}`}
                </p>
              </div>

              <div className="text-left sm:text-right shrink-0">
                <div className="font-mono font-bold text-slate-900">
                  {formatQty(m.qty_snapshot, m.unit_name || unitName)}
                </div>
                <div className="text-[11px] text-slate-400 font-mono">
                  Остаток: {formatQty(m.balance_before_store)} → {formatQty(m.balance_after_store, m.unit_name || unitName)}
                </div>
              </div>
            </div>
          ))}
          {productMovements.length > historyPageSize && (
            <PaginationControls
              currentPage={historyPage}
              totalItems={productMovements.length}
              pageSize={historyPageSize}
              onPageChange={setHistoryPage}
              itemName="операций"
            />
          )}
        </div>
      )}
    </div>
  );
}
