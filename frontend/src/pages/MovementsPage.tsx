import { useState, useMemo } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Calendar,
  FileText,
  Layers,
  Package,
  RotateCw,
  Search,
  Truck,
  Warehouse,
  X,
} from "lucide-react";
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
  SPLIT_OUT: { label: "Отделение веса (дробление)", badge: "bg-amber-50 text-amber-700 border-amber-200" },
  PROCESSING_CONSUME: { label: "Списание в обвалку", badge: "bg-purple-50 text-purple-700 border-purple-200" },
  PROCESSING_PRODUCE: { label: "Выпуск готовой продукции", badge: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  SHIPMENT: { label: "Отгрузка покупателю", badge: "bg-slate-100 text-slate-700 border-slate-300" },
};

function formatGroupDate(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);

    const isToday =
      d.getFullYear() === today.getFullYear() &&
      d.getMonth() === today.getMonth() &&
      d.getDate() === today.getDate();

    const isYesterday =
      d.getFullYear() === yesterday.getFullYear() &&
      d.getMonth() === yesterday.getMonth() &&
      d.getDate() === yesterday.getDate();

    const formatted = d.toLocaleDateString("ru-RU", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });

    if (isToday) return `Сегодня, ${formatted}`;
    if (isYesterday) return `Вчера, ${formatted}`;
    return formatted;
  } catch {
    return dateStr;
  }
}

export function MovementsPage() {
  const navigate = useNavigate();
  const [viewMode, setViewMode] = useState<"by_date" | "by_store" | "by_batch">("by_date");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStoreId, setSelectedStoreId] = useState<string>("ALL");
  const [selectedEventType, setSelectedEventType] = useState<string>("ALL");

  // Modals state
  const [activeItemForDetail, setActiveItemForDetail] = useState<MovementFeedItem | null>(null);
  const [expandedStores, setExpandedStores] = useState<Record<string, boolean>>({});

  // 1. Fetch movements feed from unified passport kernel
  const {
    data: allMovements = [],
    isLoading,
    isRefetching,
    refetch,
  } = useQuery<MovementFeedItem[]>({
    queryKey: ["passports", "movements-feed"],
    queryFn: () => apiRequest<MovementFeedItem[]>("/api/v1/passports/movements-feed?limit=500"),
  });

  // Extract unique stores from movements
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
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [allMovements]);

  // Filter movements
  const filteredMovements = useMemo(() => {
    return allMovements.filter((m) => {
      // Store filter
      if (selectedStoreId !== "ALL") {
        if (m.to_store_id !== selectedStoreId && m.from_store_id !== selectedStoreId) {
          return false;
        }
      }

      // Event type filter
      if (selectedEventType !== "ALL" && m.event_type !== selectedEventType) {
        return false;
      }

      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchCode = m.passport_code.toLowerCase().includes(q);
        const matchProd = m.product_name.toLowerCase().includes(q);
        const matchBarcode = m.barcode.includes(q);
        const matchNotes = m.notes ? m.notes.toLowerCase().includes(q) : false;
        const matchOperator = m.operator_name.toLowerCase().includes(q);

        if (!matchCode && !matchProd && !matchBarcode && !matchNotes && !matchOperator) {
          return false;
        }
      }

      return true;
    });
  }, [allMovements, selectedStoreId, selectedEventType, searchQuery]);

  // Grouping for "by_date" (Daily shift log for workers)
  const groupedByDate = useMemo(() => {
    const groups = new Map<string, MovementFeedItem[]>();
    filteredMovements.forEach((m) => {
      const dateKey = formatGroupDate(m.registered_at);
      if (!groups.has(dateKey)) {
        groups.set(dateKey, []);
      }
      groups.get(dateKey)!.push(m);
    });
    return Array.from(groups.entries());
  }, [filteredMovements]);

  // Grouping for "by_store"
  const groupedByStore = useMemo(() => {
    const groups = new Map<string, MovementFeedItem[]>();
    filteredMovements.forEach((m) => {
      const storeName = m.to_store_name || m.from_store_name || "Центральный склад";
      if (!groups.has(storeName)) {
        groups.set(storeName, []);
      }
      groups.get(storeName)!.push(m);
    });
    return Array.from(groups.entries());
  }, [filteredMovements]);

  // Grouping for "by_batch"
  const groupedByBatch = useMemo(() => {
    const groups = new Map<string, MovementFeedItem[]>();
    filteredMovements.forEach((m) => {
      const batchKey = `Партия № ${m.passport_code || "Без номера"}`;
      if (!groups.has(batchKey)) {
        groups.set(batchKey, []);
      }
      groups.get(batchKey)!.push(m);
    });
    return Array.from(groups.entries());
  }, [filteredMovements]);

  return (
    <div className="space-y-6">
      {/* Page Title & View Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2.5">
            <Truck className="h-6 w-6 text-[#8B1D1D] stroke-[1.75]" />
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-slate-900">
              Движение продукции
            </h1>
          </div>
          <p className="text-xs md:text-sm text-slate-500 mt-1">
            Сквозная история перемещений, дробления партий, обвалки и изменения остатков на складах
          </p>
        </div>

        {/* View Mode Toggle: По дням | По складам | По партиям */}
        <div className="grid grid-cols-3 sm:flex items-center gap-1 bg-slate-100 p-1 rounded-xl w-full sm:w-auto sm:self-auto border border-slate-200/60">
          <button
            type="button"
            onClick={() => setViewMode("by_date")}
            className={cn(
              "h-9 sm:h-auto px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap",
              viewMode === "by_date"
                ? "bg-white text-[#8B1D1D] shadow-xs font-bold"
                : "text-slate-600 hover:text-slate-900"
            )}
          >
            <Calendar className="w-3.5 h-3.5 shrink-0" />
            <span>По дням</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode("by_store")}
            className={cn(
              "h-9 sm:h-auto px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap",
              viewMode === "by_store"
                ? "bg-white text-[#8B1D1D] shadow-xs font-bold"
                : "text-slate-600 hover:text-slate-900"
            )}
          >
            <Warehouse className="w-3.5 h-3.5 shrink-0" />
            <span>По складам</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode("by_batch")}
            className={cn(
              "h-9 sm:h-auto px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap",
              viewMode === "by_batch"
                ? "bg-white text-[#8B1D1D] shadow-xs font-bold"
                : "text-slate-600 hover:text-slate-900"
            )}
          >
            <Layers className="w-3.5 h-3.5 shrink-0" />
            <span>По партиям</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 sm:gap-3">
        {/* Search */}
        <div className="relative w-full sm:max-w-sm">
          <Search className="absolute left-3 top-3 sm:top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            placeholder="Поиск по номеру партии, товару..."
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
            }}
            className="w-full h-11 sm:h-9 pl-9 pr-4 text-base md:text-sm bg-white border border-slate-200 rounded-xl focus:outline-hidden focus:border-[#8B1D1D] shadow-2xs"
          />
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:flex sm:items-center gap-2 w-full sm:w-auto">
          <select
            value={selectedStoreId}
            onChange={(e) => {
              setSelectedStoreId(e.target.value);
            }}
            className="w-full sm:w-auto h-11 sm:h-9 px-3 text-base md:text-sm bg-white border border-slate-200 rounded-xl text-slate-700 focus:outline-hidden focus:border-[#8B1D1D] shadow-2xs cursor-pointer"
          >
            <option value="ALL">Все склады</option>
            {storesList.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <select
              value={selectedEventType}
              onChange={(e) => {
                setSelectedEventType(e.target.value);
              }}
              className="flex-1 sm:flex-none min-w-0 h-11 sm:h-9 px-3 text-base md:text-sm bg-white border border-slate-200 rounded-xl text-slate-700 focus:outline-hidden focus:border-[#8B1D1D] shadow-2xs cursor-pointer"
            >
              <option value="ALL">Все операции</option>
              <option value="INITIAL_RECEIPT">Приемка сырья</option>
              <option value="DISPATCH">Отправка</option>
              <option value="ACCEPT_RECEIPT">Приемка</option>
              <option value="SPLIT_OUT">Дробление (отделение веса)</option>
              <option value="PROCESSING_CONSUME">Списание в обвалку</option>
              <option value="PROCESSING_PRODUCE">Выпуск ГП</option>
            </select>

            <button
              type="button"
              onClick={() => refetch()}
              disabled={isLoading || isRefetching}
              className="h-11 w-11 sm:h-9 sm:w-9 flex items-center justify-center bg-white border border-slate-200 rounded-xl text-slate-500 hover:text-slate-800 hover:bg-slate-50 transition-colors shadow-2xs cursor-pointer shrink-0"
              title="Обновить журнал"
            >
              <RotateCw className={cn("w-4 h-4", isRefetching && "animate-spin")} />
            </button>
          </div>
        </div>
      </div>

      {/* Movements Content */}
      {isLoading ? (
        <div className="p-16 text-center text-slate-400 text-sm">
          Загрузка журнала движений продукции...
        </div>
      ) : filteredMovements.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-slate-500 text-sm">
          Движения не найдены по заданным критериям фильтра.
        </div>
      ) : viewMode === "by_date" ? (
        /* View Mode: By Date / Shifts (Clear for warehouse workers) */
        <div className="space-y-6">
          {groupedByDate.map(([dateTitle, items]) => (
            <div
              key={dateTitle}
              className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden"
            >
              <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-[#8B1D1D]" />
                  <h3 className="text-sm font-bold text-slate-900">{dateTitle}</h3>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600 font-semibold">
                    {items.length} операций
                  </span>
                </div>
              </div>

              <div className="divide-y divide-slate-100">
                {items.map((m) => {
                  const evMeta = EVENT_TYPE_MAP[m.event_type] || {
                    label: m.event_type,
                    badge: "bg-slate-100 text-slate-700 border-slate-200",
                  };

                  return (
                    <div
                      key={m.id}
                      onClick={() => setActiveItemForDetail(m)}
                      className="px-4 sm:px-5 py-3.5 hover:bg-slate-50/80 transition-colors cursor-pointer flex flex-col md:flex-row md:items-center justify-between gap-2.5 sm:gap-3 text-xs"
                    >
                      <div className="flex flex-wrap sm:flex-nowrap items-start md:items-center gap-2 sm:gap-3 min-w-0">
                        <span
                          className={cn(
                            "px-2 py-0.5 rounded text-[11px] font-semibold border shrink-0",
                            evMeta.badge
                          )}
                        >
                          {evMeta.label}
                        </span>
                        {m.fifo_bypassed && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-300 shrink-0">
                            В обход партии № {m.recommended_passport_code || "..."}
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-[#8B1D1D]">
                              № {m.passport_code}
                            </span>
                            <span className="font-semibold text-slate-900 truncate">
                              {m.product_name}
                            </span>
                          </div>
                          <p className="text-slate-500 text-[11px] truncate mt-0.5">
                            {m.notes || `${m.from_location_name} → ${m.to_location_name}`}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between md:justify-end gap-6 shrink-0">
                        <div className="text-left md:text-right">
                          <div className="font-mono font-bold text-slate-900">
                            {formatQty(m.qty_snapshot, m.unit_name)}
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono">
                            Было: {formatQty(m.balance_before_store)} → Стало: {formatQty(m.balance_after_store)}
                          </div>
                        </div>

                        <div className="text-right">
                          <div className="text-slate-500 font-medium">{m.operator_name}</div>
                          <div className="text-[10px] text-slate-400">
                            {formatDushanbeDateTime(m.registered_at)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : viewMode === "by_store" ? (
        /* View Mode 1: By Warehouse Groups */
        <div className="space-y-6">
          {groupedByStore.map(([storeName, items]) => {
            const isExpanded = Boolean(expandedStores[storeName]);
            const visibleItems = isExpanded ? items : items.slice(0, 10);

            return (
            <div
              key={storeName}
              className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden"
            >
              <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <Warehouse className="w-4 h-4 text-[#8B1D1D]" />
                  <h3 className="text-sm font-bold text-slate-900">{storeName}</h3>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600 font-semibold">
                    {items.length} операций
                  </span>
                </div>
                {items.length > 10 && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedStores((prev) => ({ ...prev, [storeName]: !prev[storeName] }))
                    }
                    className="text-xs font-semibold text-[#8B1D1D] hover:underline cursor-pointer"
                  >
                    {isExpanded ? "Свернуть (первые 10)" : `Показать все (${items.length})`}
                  </button>
                )}
              </div>

              <div className="divide-y divide-slate-100">
                {visibleItems.map((m) => {
                  const evMeta = EVENT_TYPE_MAP[m.event_type] || {
                    label: m.event_type,
                    badge: "bg-slate-100 text-slate-700 border-slate-200",
                  };

                  return (
                    <div
                      key={m.id}
                      onClick={() => setActiveItemForDetail(m)}
                      className="px-4 sm:px-5 py-3.5 hover:bg-slate-50/80 transition-colors cursor-pointer flex flex-col md:flex-row md:items-center justify-between gap-2.5 sm:gap-3 text-xs"
                    >
                      <div className="flex flex-wrap sm:flex-nowrap items-start md:items-center gap-2 sm:gap-3 min-w-0">
                        <span
                          className={cn(
                            "px-2 py-0.5 rounded text-[11px] font-semibold border shrink-0",
                            evMeta.badge
                          )}
                        >
                          {evMeta.label}
                        </span>
                        {m.fifo_bypassed && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-300 shrink-0">
                            В обход партии № {m.recommended_passport_code || "..."}
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-[#8B1D1D]">
                              № {m.passport_code}
                            </span>
                            <span className="font-semibold text-slate-900 truncate">
                              {m.product_name}
                            </span>
                          </div>
                          <p className="text-slate-500 text-[11px] truncate mt-0.5">
                            {m.notes || `${m.from_location_name} → ${m.to_location_name}`}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between md:justify-end gap-6 shrink-0">
                        <div className="text-left md:text-right">
                          <div className="font-mono font-bold text-slate-900">
                            {formatQty(m.qty_snapshot, m.unit_name)}
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono">
                            Было: {formatQty(m.balance_before_store)} → Стало: {formatQty(m.balance_after_store)}
                          </div>
                        </div>

                        <div className="text-right">
                          <div className="text-slate-500 font-medium">{m.operator_name}</div>
                          <div className="text-[10px] text-slate-400">
                            {formatDushanbeDateTime(m.registered_at)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {items.length > 10 && (
                <div className="px-5 py-2.5 bg-slate-50/70 border-t border-slate-100 text-center">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedStores((prev) => ({ ...prev, [storeName]: !prev[storeName] }))
                    }
                    className="text-xs font-semibold text-[#8B1D1D] hover:underline cursor-pointer"
                  >
                    {isExpanded ? "Свернуть список" : `Показать все (${items.length})`}
                  </button>
                </div>
              )}
            </div>
            );
          })}
        </div>
      ) : (
        /* View Mode 2: By Batch (Lifecycle) */
        <div className="space-y-6">
          {groupedByBatch.map(([batchTitle, items]) => (
            <div
              key={batchTitle}
              className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden"
            >
              <div className="px-4 sm:px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Package className="w-4 h-4 text-[#8B1D1D] shrink-0" />
                  <h3 className="text-sm font-bold text-slate-900 font-mono truncate">{batchTitle}</h3>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600 font-semibold shrink-0">
                    {items.length} шагов
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => navigate(`/passports/${encodeURIComponent(items[0].passport_code || items[0].passport_id)}`)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#8B1D1D] hover:underline cursor-pointer shrink-0"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Паспорт партии</span>
                </button>
              </div>

              <div className="divide-y divide-slate-100">
                {items.map((m) => {
                  const evMeta = EVENT_TYPE_MAP[m.event_type] || {
                    label: m.event_type,
                    badge: "bg-slate-100 text-slate-700 border-slate-200",
                  };

                  return (
                    <div
                      key={m.id}
                      onClick={() => setActiveItemForDetail(m)}
                      className="px-4 sm:px-5 py-3.5 hover:bg-slate-50/80 transition-colors cursor-pointer flex flex-col md:flex-row md:items-center justify-between gap-2.5 sm:gap-3 text-xs"
                    >
                      <div className="flex flex-wrap sm:flex-nowrap items-start md:items-center gap-2 sm:gap-3 min-w-0">
                        <span
                          className={cn(
                            "px-2 py-0.5 rounded text-[11px] font-semibold border shrink-0",
                            evMeta.badge
                          )}
                        >
                          {evMeta.label}
                        </span>
                        {m.fifo_bypassed && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-300 shrink-0">
                            В обход партии № {m.recommended_passport_code || "..."}
                          </span>
                        )}
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900 truncate">
                            {m.product_name} ({m.state_snapshot})
                          </span>
                          <p className="text-slate-500 text-[11px] truncate mt-0.5">
                            {m.notes || `${m.from_location_name} → ${m.to_location_name}`}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between md:justify-end gap-6 shrink-0">
                        <div className="text-left md:text-right">
                          <div className="font-mono font-bold text-slate-900">
                            {formatQty(m.qty_snapshot, m.unit_name)}
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono">
                            Остаток: {formatQty(m.balance_after_store, m.unit_name)}
                          </div>
                        </div>

                        <div className="text-right">
                          <div className="text-slate-500 font-medium">{m.operator_name}</div>
                          <div className="text-[10px] text-slate-400">
                            {formatDushanbeDateTime(m.registered_at)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Movement Event Detail Modal (Human Language, 10 fields snapshot) */}
      {activeItemForDetail && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
              <div>
                <h3 className="text-base font-bold text-slate-900">Детали операции</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Версионный снимок события в журнале движений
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
                  <div className="text-slate-400 font-medium">Тип события:</div>
                  <div className="font-semibold text-slate-800 mt-0.5">
                    {EVENT_TYPE_MAP[activeItemForDetail.event_type]?.label || activeItemForDetail.event_type}
                  </div>
                </div>
              </div>

              <div className="space-y-2 border-t border-slate-100 pt-3">
                <div className="flex justify-between py-1 border-b border-slate-50">
                  <span className="text-slate-400">Продукция:</span>
                  <span className="font-semibold text-slate-800">{activeItemForDetail.product_name}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-50">
                  <span className="text-slate-400">Состояние:</span>
                  <span className="font-semibold text-slate-800">{activeItemForDetail.state_snapshot || "Охлажденное"}</span>
                </div>
                {activeItemForDetail.state_changed_from && (
                  <div className="flex justify-between py-1 border-b border-slate-50">
                    <span className="text-slate-400">Смена состояния с:</span>
                    <span className="font-semibold text-amber-600">{activeItemForDetail.state_changed_from}</span>
                  </div>
                )}
                {activeItemForDetail.fifo_bypassed && (
                  <div className="flex justify-between py-1.5 border-b border-amber-200 bg-amber-50 px-2 rounded-lg text-amber-900">
                    <span className="font-semibold">Очередность:</span>
                    <span className="font-bold">
                      Отправлена в обход более ранней партии № {activeItemForDetail.recommended_passport_code || "..."}
                    </span>
                  </div>
                )}
                <div className="flex justify-between py-1 border-b border-slate-50">
                  <span className="text-slate-400">Количество / Вес:</span>
                  <span className="font-mono font-bold text-slate-900">
                    {formatQty(activeItemForDetail.qty_snapshot, activeItemForDetail.unit_name)}
                  </span>
                </div>
                {activeItemForDetail.qty_delta !== 0 && (
                  <div className="flex justify-between py-1 border-b border-slate-50">
                    <span className="text-slate-400">Разница веса / Усушка:</span>
                    <span className={cn("font-mono font-bold", activeItemForDetail.qty_delta < 0 ? "text-red-600" : "text-emerald-600")}>
                      {activeItemForDetail.qty_delta > 0 ? `+${formatQty(activeItemForDetail.qty_delta, activeItemForDetail.unit_name)}` : formatQty(activeItemForDetail.qty_delta, activeItemForDetail.unit_name)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between py-1 border-b border-slate-50">
                  <span className="text-slate-400">Остаток на складе (было → стало):</span>
                  <span className="font-mono font-semibold text-slate-800">
                    {formatQty(activeItemForDetail.balance_before_store)} → {formatQty(activeItemForDetail.balance_after_store, activeItemForDetail.unit_name)}
                  </span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-50">
                  <span className="text-slate-400">Откуда:</span>
                  <span className="font-medium text-slate-700">{activeItemForDetail.from_location_name}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-50">
                  <span className="text-slate-400">Куда:</span>
                  <span className="font-medium text-slate-700">{activeItemForDetail.to_location_name}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-50">
                  <span className="text-slate-400">Ответственный оператор:</span>
                  <span className="font-semibold text-slate-800">{activeItemForDetail.operator_name}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-50">
                  <span className="text-slate-400">Время регистрации:</span>
                  <span className="text-slate-700">{formatDushanbeDateTime(activeItemForDetail.registered_at)}</span>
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
                  const targetCode = activeItemForDetail.passport_code || activeItemForDetail.passport_id;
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
