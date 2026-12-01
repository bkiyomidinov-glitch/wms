import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  FileText,
  RotateCw,
  Search,
  Truck,
  X,
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { apiRequest } from "@/lib/api";
import { cn, formatDushanbeDateTime, formatQty } from "@/lib/utils";

interface MovementFeedItem {
  id: string;
  passport_id: string;
  passport_code: string;
  event_type: string;
  product_name: string;
  barcode: string;
  unit_name: string;
  state_snapshot?: string;
  state_changed_from?: string | null;
  product_type_snapshot?: string;
  qty_snapshot: number;
  qty_delta: number;
  batch_number?: string;
  production_date?: string;
  storage_responsible?: string;
  registered_at: string;
  operator_name: string;
  to_location_name: string;
  to_store_id?: string | null;
  to_store_name?: string;
  from_location_name: string;
  from_store_id?: string | null;
  from_store_name?: string;
  balance_before_store: number;
  balance_after_store: number;
  fifo_bypassed?: boolean;
  recommended_passport_code?: string | null;
  notes?: string;
  custom_attributes?: Record<string, any>;
}

const EVENT_TYPE_MAP: Record<string, { label: string; badge: string }> = {
  INITIAL_RECEIPT: { label: "Первичная приемка", badge: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  DISPATCH: { label: "Отправка на склад", badge: "bg-blue-50 text-blue-700 border-blue-200" },
  ACCEPT_RECEIPT: { label: "Приемка на складе", badge: "bg-teal-50 text-teal-700 border-teal-200" },
  SPLIT_OUT: { label: "Отделение веса", badge: "bg-amber-50 text-amber-700 border-amber-200" },
  PROCESSING_CONSUME: { label: "Списание в переработку", badge: "bg-purple-50 text-purple-700 border-purple-200" },
  PROCESSING_PRODUCE: { label: "Выпуск продукции", badge: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  SHIPMENT: { label: "Отгрузка покупателю", badge: "bg-slate-100 text-slate-700 border-slate-300" },
};

function toDushanbeYmd(iso: string): string {
  try {
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Dushanbe",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

export function MovementsPage() {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStoreId, setSelectedStoreId] = useState<string>("ALL");
  const [selectedEventType, setSelectedEventType] = useState<string>("ALL");
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [activeItemForDetail, setActiveItemForDetail] = useState<MovementFeedItem | null>(null);

  const {
    data: allMovements = [],
    isLoading,
    isRefetching,
    refetch,
  } = useQuery<MovementFeedItem[]>({
    queryKey: ["passports", "movements-feed"],
    queryFn: () => apiRequest<MovementFeedItem[]>("/api/v1/passports/movements-feed?limit=2000"),
  });

  const storesList = useMemo(() => {
    const map = new Map<string, string>();
    allMovements.forEach((m) => {
      if (m.to_store_id && m.to_store_name) {
        map.set(m.to_store_id, m.to_store_name);
      }
      if (m.from_store_id && m.from_store_name) {
        map.set(m.from_store_id, m.from_store_name);
      }
    });
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  }, [allMovements]);

  const filteredMovements = useMemo(() => {
    return allMovements.filter((m) => {
      if (selectedStoreId !== "ALL") {
        if (m.to_store_id !== selectedStoreId && m.from_store_id !== selectedStoreId) {
          return false;
        }
      }

      if (selectedEventType !== "ALL" && m.event_type !== selectedEventType) {
        return false;
      }

      if (selectedDate && toDushanbeYmd(m.registered_at) !== selectedDate) {
        return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchCode = (m.passport_code || "").toLowerCase().includes(q);
        const matchProd = (m.product_name || "").toLowerCase().includes(q);
        const matchBarcode = (m.barcode || "").toLowerCase().includes(q);
        const matchNotes = (m.notes || "").toLowerCase().includes(q);
        const matchOperator = (m.operator_name || "").toLowerCase().includes(q);
        const matchRoute =
          (m.from_location_name || "").toLowerCase().includes(q) ||
          (m.to_location_name || "").toLowerCase().includes(q);

        if (!matchCode && !matchProd && !matchBarcode && !matchNotes && !matchOperator && !matchRoute) {
          return false;
        }
      }

      return true;
    });
  }, [allMovements, selectedStoreId, selectedEventType, selectedDate, searchQuery]);

  const paginatedMovements = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredMovements.slice(start, start + pageSize);
  }, [filteredMovements, page, pageSize]);

  const hasFilters =
    Boolean(searchQuery.trim()) ||
    selectedStoreId !== "ALL" ||
    selectedEventType !== "ALL" ||
    Boolean(selectedDate);

  const resetFilters = () => {
    setSearchQuery("");
    setSelectedStoreId("ALL");
    setSelectedEventType("ALL");
    setSelectedDate("");
    setPage(1);
  };

  return (
    <div className="space-y-5 max-w-7xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2.5">
            <Truck className="h-6 w-6 text-[#8B1D1D] stroke-[1.75]" />
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-slate-900">
              Движение продукции
            </h1>
            {filteredMovements.length > 0 && (
              <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                {filteredMovements.length}
              </span>
            )}
          </div>
          <p className="text-xs md:text-sm text-slate-500 mt-1">
            Единый табличный журнал перемещений, дробления партий, переработки и изменения остатков
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <span className="text-xs text-slate-500">На странице:</span>
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="h-9 px-2.5 text-xs font-semibold bg-white border border-slate-200 rounded-lg text-slate-700 cursor-pointer"
          >
            <option value={20}>20</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
          </select>
        </div>
      </div>

      {/* ONE Wide Unified Filter Panel (Zero scattered bars or modal filter button) */}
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
                placeholder="Партия №, товар, штрихкод, маршрут или сотрудник..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                className="w-full h-11 sm:h-10 pl-9 pr-8 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-hidden focus:border-[#8B1D1D]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setPage(1);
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
              Склад / Цех
            </label>
            <select
              value={selectedStoreId}
              onChange={(e) => {
                setSelectedStoreId(e.target.value);
                setPage(1);
              }}
              className="w-full h-11 sm:h-10 px-3 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-700 focus:bg-white focus:outline-hidden focus:border-[#8B1D1D] cursor-pointer"
            >
              <option value="ALL">Все склады</option>
              {storesList.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2 space-y-1">
            <label className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Тип операции
            </label>
            <select
              value={selectedEventType}
              onChange={(e) => {
                setSelectedEventType(e.target.value);
                setPage(1);
              }}
              className="w-full h-11 sm:h-10 px-3 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-700 focus:bg-white focus:outline-hidden focus:border-[#8B1D1D] cursor-pointer"
            >
              <option value="ALL">Все операции</option>
              <option value="INITIAL_RECEIPT">Первичная приемка</option>
              <option value="DISPATCH">Отправка</option>
              <option value="ACCEPT_RECEIPT">Приемка</option>
              <option value="SPLIT_OUT">Отделение веса</option>
              <option value="PROCESSING_CONSUME">Списание в переработку</option>
              <option value="PROCESSING_PRODUCE">Выпуск продукции</option>
              <option value="SHIPMENT">Отгрузка покупателю</option>
            </select>
          </div>

          <div className="lg:col-span-2 space-y-1">
            <label className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              Дата
            </label>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                setPage(1);
              }}
              className="w-full h-11 sm:h-10 px-3 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl text-slate-700 focus:bg-white focus:outline-hidden focus:border-[#8B1D1D]"
            />
          </div>

          <div className="lg:col-span-1 flex items-center justify-end gap-1.5">
            {hasFilters && (
              <button
                type="button"
                onClick={resetFilters}
                title="Сбросить фильтры"
                className="h-11 sm:h-10 px-3 lg:px-2.5 flex items-center justify-center bg-red-50 border border-red-200 rounded-xl text-[#8B1D1D] hover:bg-red-100 text-xs font-semibold cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => refetch()}
              disabled={isLoading || isRefetching}
              className="h-11 w-11 sm:h-10 sm:w-10 flex items-center justify-center bg-white border border-slate-200 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors cursor-pointer shrink-0"
              title="Обновить журнал"
            >
              <RotateCw className={cn("w-4 h-4", isRefetching && "animate-spin")} />
            </button>
          </div>
        </div>
      </div>

      {/* Movements Table & Mobile Cards */}
      {isLoading ? (
        <div className="p-16 text-center bg-white border border-slate-200 rounded-2xl text-slate-400 text-sm">
          Загрузка журнала движений продукции...
        </div>
      ) : filteredMovements.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center space-y-2 text-slate-500 text-sm">
          <div>Движения не найдены по заданным параметрам фильтра.</div>
          {hasFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="text-xs font-semibold text-[#8B1D1D] hover:underline cursor-pointer"
            >
              Сбросить фильтры
            </button>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-2xs overflow-hidden">
          {/* Mobile Cards (< 768px) */}
          <div className="md:hidden divide-y divide-slate-100">
            {paginatedMovements.map((m) => {
              const evMeta = EVENT_TYPE_MAP[m.event_type] || {
                label: m.event_type,
                badge: "bg-slate-100 text-slate-700 border-slate-200",
              };
              return (
                <div
                  key={m.id}
                  onClick={() => setActiveItemForDetail(m)}
                  className="p-4 space-y-2 hover:bg-slate-50/80 transition-colors cursor-pointer text-xs"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span
                      className={cn(
                        "px-2 py-0.5 rounded text-[11px] font-semibold border",
                        evMeta.badge
                      )}
                    >
                      {evMeta.label}
                    </span>
                    <span className="text-[11px] text-slate-400 font-mono">
                      {formatDushanbeDateTime(m.registered_at)}
                    </span>
                  </div>

                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono font-bold text-[#8B1D1D]">
                          № {m.passport_code}
                        </span>
                        <span className="font-semibold text-slate-900 break-words">
                          {m.product_name}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 break-words">
                        {m.from_location_name} → {m.to_location_name}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="font-mono font-bold text-slate-900">
                        {formatQty(m.qty_snapshot, m.unit_name)}
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono">
                        {formatQty(m.balance_before_store)} → {formatQty(m.balance_after_store)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1 border-t border-slate-100">
                    <span>{m.operator_name}</span>
                    {m.state_snapshot && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                        {m.state_snapshot}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table (>= 768px) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px] xl:text-[11px]">
                <tr>
                  <th className="px-2.5 xl:px-3.5 py-3 whitespace-nowrap">Дата</th>
                  <th className="px-2.5 xl:px-3.5 py-3">Операция</th>
                  <th className="px-2.5 xl:px-3.5 py-3 whitespace-nowrap">Партия</th>
                  <th className="px-2.5 xl:px-3.5 py-3">Товар</th>
                  <th className="px-2.5 xl:px-3.5 py-3">Маршрут / Примечание</th>
                  <th className="px-2.5 xl:px-3.5 py-3 text-right whitespace-nowrap">Кол-во</th>
                  <th className="px-2.5 xl:px-3.5 py-3 text-right whitespace-nowrap">Остаток</th>
                  <th className="px-2.5 xl:px-3.5 py-3">Оператор</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedMovements.map((m) => {
                  const evMeta = EVENT_TYPE_MAP[m.event_type] || {
                    label: m.event_type,
                    badge: "bg-slate-100 text-slate-700 border-slate-200",
                  };
                  const formattedDt = formatDushanbeDateTime(m.registered_at);
                  const [datePart, timePart] = formattedDt.includes(",")
                    ? formattedDt.split(",").map((s) => s.trim())
                    : [formattedDt, ""];

                  return (
                    <tr
                      key={m.id}
                      onClick={() => setActiveItemForDetail(m)}
                      className="hover:bg-slate-50/80 transition-colors cursor-pointer align-top"
                    >
                      <td className="px-2.5 xl:px-3.5 py-2.5 font-mono text-[11px] text-slate-600 whitespace-nowrap leading-tight">
                        <div>{datePart}</div>
                        {timePart && <div className="text-[10px] text-slate-400">{timePart}</div>}
                      </td>

                      <td className="px-2.5 xl:px-3.5 py-2.5">
                        <div className="flex flex-col items-start gap-1">
                          <span
                            className={cn(
                              "px-2 py-0.5 rounded text-[11px] font-semibold border leading-tight",
                              evMeta.badge
                            )}
                          >
                            {evMeta.label}
                          </span>
                          {m.fifo_bypassed && (
                            <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-300 leading-tight">
                              В обход № {m.recommended_passport_code || "..."}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-2.5 xl:px-3.5 py-2.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            navigate(
                              `/passports/${encodeURIComponent(m.passport_code || m.passport_id)}`
                            );
                          }}
                          className="font-mono font-bold text-[#8B1D1D] hover:underline cursor-pointer"
                        >
                          № {m.passport_code}
                        </button>
                      </td>

                      <td className="px-2.5 xl:px-3.5 py-2.5 min-w-[100px]">
                        <div className="font-semibold text-slate-900 leading-tight">{m.product_name}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5 leading-tight">
                          {m.state_snapshot || "—"}
                          {m.state_changed_from ? ` (с ${m.state_changed_from})` : ""}
                        </div>
                      </td>

                      <td className="px-2.5 xl:px-3.5 py-2.5 min-w-[130px] max-w-[220px]">
                        <div className="flex items-center gap-1 text-slate-700 flex-wrap leading-tight">
                          <span className="font-medium break-words">{m.from_location_name}</span>
                          <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />
                          <span className="font-semibold text-slate-900 break-words">{m.to_location_name}</span>
                        </div>
                        {m.notes && (
                          <div className="text-[11px] text-slate-400 line-clamp-1 mt-0.5" title={m.notes}>
                            {m.notes}
                          </div>
                        )}
                      </td>

                      <td className="px-2.5 xl:px-3.5 py-2.5 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                        {formatQty(m.qty_snapshot, m.unit_name)}
                      </td>

                      <td
                        className="px-2.5 xl:px-3.5 py-2.5 text-right font-mono text-[11px] text-slate-600 whitespace-nowrap"
                        title="Остаток на складе: было → стало"
                      >
                        <div className="text-slate-400 text-[10px]">
                          {formatQty(m.balance_before_store)} →
                        </div>
                        <strong className="text-slate-900">
                          {formatQty(m.balance_after_store, m.unit_name)}
                        </strong>
                      </td>

                      <td className="px-2.5 xl:px-3.5 py-2.5 text-slate-700 leading-tight">
                        {m.operator_name}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <PaginationControls
            currentPage={page}
            totalItems={filteredMovements.length}
            pageSize={pageSize}
            onPageChange={setPage}
            itemName="операций"
          />
        </div>
      )}

      {/* Movement Event Detail Modal */}
      {activeItemForDetail &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150">
            <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-hidden flex flex-col max-h-[85vh]">
              <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
                <div>
                  <h3 className="text-base font-bold text-slate-900">Детали операции</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Снимок события в журнале движений
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveItemForDetail(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-200/60 rounded-lg transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 overflow-y-auto space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-3 p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <div>
                    <div className="text-slate-400 font-medium">Номер партии:</div>
                    <div className="font-mono font-bold text-base text-[#8B1D1D] mt-0.5">
                      № {activeItemForDetail.passport_code}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400 font-medium">Тип операции:</div>
                    <div className="font-semibold text-slate-800 mt-0.5">
                      {EVENT_TYPE_MAP[activeItemForDetail.event_type]?.label ||
                        activeItemForDetail.event_type}
                    </div>
                  </div>
                </div>

                <div className="space-y-2 border-t border-slate-100 pt-3">
                  <div className="flex justify-between py-1 border-b border-slate-50 gap-2">
                    <span className="text-slate-400">Продукция:</span>
                    <span className="font-semibold text-slate-800 text-right">
                      {activeItemForDetail.product_name}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50 gap-2">
                    <span className="text-slate-400">Состояние:</span>
                    <span className="font-semibold text-slate-800">
                      {activeItemForDetail.state_snapshot || "Охлажденное"}
                    </span>
                  </div>
                  {activeItemForDetail.state_changed_from && (
                    <div className="flex justify-between py-1 border-b border-slate-50 gap-2">
                      <span className="text-slate-400">Смена состояния с:</span>
                      <span className="font-semibold text-amber-600">
                        {activeItemForDetail.state_changed_from}
                      </span>
                    </div>
                  )}
                  {activeItemForDetail.fifo_bypassed && (
                    <div className="flex justify-between py-1.5 border-b border-amber-200 bg-amber-50 px-2 rounded-lg text-amber-900 gap-2">
                      <span className="font-semibold">Очередность:</span>
                      <span className="font-bold text-right">
                        В обход более ранней партии №{" "}
                        {activeItemForDetail.recommended_passport_code || "..."}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between py-1 border-b border-slate-50 gap-2">
                    <span className="text-slate-400">Количество / Вес:</span>
                    <span className="font-mono font-bold text-slate-900">
                      {formatQty(activeItemForDetail.qty_snapshot, activeItemForDetail.unit_name)}
                    </span>
                  </div>
                  {activeItemForDetail.qty_delta !== 0 && (
                    <div className="flex justify-between py-1 border-b border-slate-50 gap-2">
                      <span className="text-slate-400">Разница веса / Усушка:</span>
                      <span
                        className={cn(
                          "font-mono font-bold",
                          activeItemForDetail.qty_delta < 0 ? "text-red-600" : "text-emerald-600"
                        )}
                      >
                        {activeItemForDetail.qty_delta > 0
                          ? `+${formatQty(activeItemForDetail.qty_delta, activeItemForDetail.unit_name)}`
                          : formatQty(activeItemForDetail.qty_delta, activeItemForDetail.unit_name)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between py-1 border-b border-slate-50 gap-2">
                    <span className="text-slate-400">Остаток (было → стало):</span>
                    <span className="font-mono font-semibold text-slate-800">
                      {formatQty(activeItemForDetail.balance_before_store)} →{" "}
                      {formatQty(
                        activeItemForDetail.balance_after_store,
                        activeItemForDetail.unit_name
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50 gap-2">
                    <span className="text-slate-400">Откуда:</span>
                    <span className="font-medium text-slate-700 text-right">
                      {activeItemForDetail.from_location_name}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50 gap-2">
                    <span className="text-slate-400">Куда:</span>
                    <span className="font-medium text-slate-700 text-right">
                      {activeItemForDetail.to_location_name}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50 gap-2">
                    <span className="text-slate-400">Ответственный оператор:</span>
                    <span className="font-semibold text-slate-800 text-right">
                      {activeItemForDetail.operator_name}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-50 gap-2">
                    <span className="text-slate-400">Время регистрации:</span>
                    <span className="text-slate-700">
                      {formatDushanbeDateTime(activeItemForDetail.registered_at)}
                    </span>
                  </div>
                  {activeItemForDetail.notes && (
                    <div className="pt-2">
                      <div className="text-slate-400 mb-1">Примечание:</div>
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 text-slate-700">
                        {activeItemForDetail.notes}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="px-6 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    const targetCode =
                      activeItemForDetail.passport_code || activeItemForDetail.passport_id;
                    setActiveItemForDetail(null);
                    navigate(`/passports/${encodeURIComponent(targetCode)}`);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#8B1D1D] bg-red-50 hover:bg-red-100 rounded-lg transition-colors cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Открыть паспорт партии</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveItemForDetail(null)}
                  className="px-4 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Закрыть
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
