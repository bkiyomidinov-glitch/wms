import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  MapPin,
  Package,
  RotateCw,
  Search,
  Warehouse,
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { apiRequest } from "@/lib/api";
import { cn, formatQty } from "@/lib/utils";
import type { StorePassportInventorySummary } from "@/types/api";

export function WarehouseDetailPage() {
  const { storeId } = useParams<{ storeId: string }>();
  const navigate = useNavigate();
  const [productSearch, setProductSearch] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 12;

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

  const filteredProducts = useMemo(() => {
    if (!summary?.products) return [];
    const q = productSearch.trim().toLowerCase();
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
  }, [summary, productSearch]);

  const paginatedProducts = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredProducts.slice(start, start + pageSize);
  }, [filteredProducts, page]);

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
    <div className="space-y-6 max-w-6xl mx-auto">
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
            <span>Остатки продукции и активных партий на складе</span>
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
            <div className="text-[10px] text-slate-400 uppercase font-bold">Партий</div>
            <div className="text-base font-bold text-slate-900 font-mono">
              {summary.passports_count}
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

      {/* Search Toolbar */}
      <div className="flex items-center justify-between gap-2.5 sm:gap-3">
        <div className="relative flex-1 sm:max-w-sm">
          <Search className="absolute left-3 top-3 sm:top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            placeholder="Поиск товара по названию или штрихкоду..."
            value={productSearch}
            onChange={(e) => {
              setProductSearch(e.target.value);
              setPage(1);
            }}
            className="w-full h-11 sm:h-9 pl-9 pr-4 text-base md:text-sm bg-white border border-slate-200 rounded-xl focus:outline-hidden focus:border-[#8B1D1D] shadow-2xs"
          />
        </div>

        <button
          type="button"
          onClick={() => refetch()}
          disabled={isRefetching}
          className="h-11 w-11 sm:h-9 sm:w-9 flex items-center justify-center bg-white border border-slate-200 rounded-xl text-slate-500 hover:text-slate-800 hover:bg-slate-50 transition-colors shadow-2xs cursor-pointer shrink-0"
          title="Обновить"
        >
          <RotateCw className={cn("w-4 h-4", isRefetching && "animate-spin")} />
        </button>
      </div>

      {/* Products List (Mobile Cards + Desktop Table) */}
      {filteredProducts.length === 0 ? (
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

          {filteredProducts.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs">
              <PaginationControls
                currentPage={page}
                totalItems={filteredProducts.length}
                pageSize={pageSize}
                onPageChange={setPage}
                itemName="позиций"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
