import { useState, useMemo } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Clock,
  RotateCw,
  Search,
  User,
  Warehouse,
  X,
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { apiRequest } from "@/lib/api";
import { cn } from "@/lib/utils";

interface HistoryItemDetails {
  date_time: string;
  store: string;
  action: string;
  passport_code?: string | null;
  product_name?: string | null;
  qty?: string | null;
  state?: string | null;
  from_location?: string | null;
  to_location?: string | null;
  operator: string;
  notes?: string | null;
}

interface HistoryItem {
  id: string;
  action_type: string;
  badge_variant: "emerald" | "blue" | "amber" | "purple" | "indigo" | "slate" | "red";
  title: string;
  store_name: string;
  store_code: string;
  store_type: string;
  timestamp: string;
  created_at: string;
  details: HistoryItemDetails;
}

interface HistoryMeResponse {
  groups: {
    SSP_RAW?: HistoryItem[];
    INTERMEDIATE_WAREHOUSE?: HistoryItem[];
    PRODUCTION?: HistoryItem[];
    FGS_WAREHOUSE?: HistoryItem[];
    SYSTEM?: HistoryItem[];
  };
  group_titles: Record<string, string>;
  total_count: number;
}

const BADGE_CLASSES: Record<string, string> = {
  emerald: "bg-emerald-50 text-emerald-700 border-emerald-200",
  blue: "bg-blue-50 text-blue-700 border-blue-200",
  amber: "bg-amber-50 text-amber-800 border-amber-200",
  purple: "bg-purple-50 text-purple-700 border-purple-200",
  indigo: "bg-indigo-50 text-indigo-700 border-indigo-200",
  red: "bg-red-50 text-[#8B1D1D] border-red-200",
  slate: "bg-slate-100 text-slate-600 border-slate-200",
};

export function JournalPage() {
  const [selectedGroup, setSelectedGroup] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const pageSize = 20;
  const [activeItemForDetail, setActiveItemForDetail] = useState<HistoryItem | null>(null);

  const {
    data: historyData,
    isLoading,
    isRefetching,
    refetch,
  } = useQuery<HistoryMeResponse>({
    queryKey: ["history", "me"],
    queryFn: () => apiRequest<HistoryMeResponse>("/api/v1/history/me"),
    refetchInterval: 15_000,
  });

  const groups = historyData?.groups || {};
  const groupTitles = historyData?.group_titles || {
    SSP_RAW: "ССП (Склад сырой продукции)",
    INTERMEDIATE_WAREHOUSE: "Склад сырья",
    PRODUCTION: "Обвалка (Цех разделки)",
    FGS_WAREHOUSE: "СГП (Склад готовой продукции)",
    SYSTEM: "Система (Входы / Выходы и Справочник)",
  };

  const groupKeys = ["SSP_RAW", "INTERMEDIATE_WAREHOUSE", "PRODUCTION", "FGS_WAREHOUSE", "SYSTEM"];

  const filteredItems = useMemo(() => {
    const keysToRead = selectedGroup === "ALL" ? groupKeys : [selectedGroup];
    const combined: HistoryItem[] = [];
    for (const k of keysToRead) {
      const list: HistoryItem[] = (groups as any)[k] || [];
      combined.push(...list);
    }
    combined.sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
    const q = searchQuery.trim().toLowerCase();
    if (!q) return combined;
    return combined.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.action_type.toLowerCase().includes(q) ||
        item.store_name.toLowerCase().includes(q) ||
        (item.details?.passport_code || "").toLowerCase().includes(q) ||
        (item.details?.product_name || "").toLowerCase().includes(q)
    );
  }, [groups, selectedGroup, searchQuery]);

  const paginatedItems = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, page]);

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-xl md:text-2xl font-bold tracking-tight text-slate-900">
            История действий
          </h1>
          <p className="text-xs md:text-sm text-slate-500 mt-1">
            Персональный журнал операций сотрудника, сгруппированный по складам и участкам
          </p>
        </div>

        <button
          type="button"
          onClick={() => refetch()}
          disabled={isLoading || isRefetching}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors self-start sm:self-auto cursor-pointer"
        >
          <RotateCw className={cn("w-3.5 h-3.5 text-slate-500", isRefetching && "animate-spin")} />
          <span>Обновить</span>
        </button>
      </div>

      {/* Warehouse Selector Tabs + Search */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 sm:p-4 shadow-2xs space-y-3">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
          <button
            type="button"
            onClick={() => {
              setSelectedGroup("ALL");
              setPage(1);
            }}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-medium shrink-0 cursor-pointer transition-colors flex items-center gap-1.5",
              selectedGroup === "ALL"
                ? "bg-[#8B1D1D] text-white shadow-xs"
                : "bg-slate-50 text-slate-600 hover:bg-slate-100 border border-slate-200"
            )}
          >
            <span>Все участки</span>
            <span
              className={cn(
                "px-1.5 py-0.2 rounded-full text-[10px] font-bold",
                selectedGroup === "ALL" ? "bg-white/20 text-white" : "bg-slate-200/70 text-slate-600"
              )}
            >
              {historyData?.total_count || 0}
            </span>
          </button>

          {groupKeys.map((key) => {
            const count = (groups as any)[key]?.length || 0;
            const label = key === "SSP_RAW"
              ? "ССП"
              : key === "INTERMEDIATE_WAREHOUSE"
              ? "Склад сырья"
              : key === "PRODUCTION"
              ? "Обвалка"
              : key === "FGS_WAREHOUSE"
              ? "СГП"
              : "Система";

            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setSelectedGroup(key);
                  setPage(1);
                }}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-medium shrink-0 cursor-pointer transition-colors flex items-center gap-1.5",
                  selectedGroup === key
                    ? "bg-[#8B1D1D] text-white shadow-xs"
                    : "bg-slate-50 text-slate-600 hover:bg-slate-100 border border-slate-200"
                )}
              >
                <span>{label}</span>
                <span
                  className={cn(
                    "px-1.5 py-0.2 rounded-full text-[10px] font-bold",
                    selectedGroup === key ? "bg-white/20 text-white" : "bg-slate-200/70 text-slate-600"
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setPage(1);
            }}
            placeholder="Поиск по действию, номеру партии, товару или складу..."
            className="w-full h-11 sm:h-10 pl-9 pr-9 text-base md:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-hidden focus:border-[#8B1D1D]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setPage(1);
              }}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Paginated History List */}
      {isLoading ? (
        <div className="p-12 text-center text-slate-400 text-sm">
          Загрузка персональной истории...
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200/90 p-10 text-center text-slate-400 text-sm shadow-2xs">
          Зарегистрированные действия не найдены
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
          <div className="divide-y divide-slate-100">
            {paginatedItems.map((item) => (
              <div
                key={item.id}
                className="px-4 sm:px-5 py-3 hover:bg-slate-50/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 text-xs"
              >
                <div className="flex items-start sm:items-center gap-2.5 sm:gap-3 min-w-0">
                  <span
                    className={cn(
                      "px-2 py-0.5 rounded text-[11px] font-semibold border shrink-0",
                      BADGE_CLASSES[item.badge_variant] || BADGE_CLASSES.slate
                    )}
                  >
                    {item.action_type}
                  </span>
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 break-words">
                      {item.title}
                    </div>
                    <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                      <Warehouse className="w-3 h-3 text-slate-400 shrink-0" />
                      <span>{item.store_name || groupTitles[item.store_type] || "Система"}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                  <span className="text-[11px] text-slate-400 font-mono">
                    {item.timestamp}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveItemForDetail(item)}
                    title="Посмотреть подробности действия"
                    className="p-1.5 rounded text-slate-400 hover:text-[#8B1D1D] hover:bg-red-50/60 transition-colors cursor-pointer"
                  >
                    <Clock className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <PaginationControls
            currentPage={page}
            totalItems={filteredItems.length}
            pageSize={pageSize}
            onPageChange={setPage}
            itemName="записей"
          />
        </div>
      )}

      {/* Action Details Modal (human-readable Russian, zero raw JSON) */}
      {activeItemForDetail && createPortal(
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] flex items-center justify-center p-4 animate-in fade-in-0 duration-150">
          <div className="bg-white w-full max-w-md rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col">
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/60">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-red-50 text-[#8B1D1D] flex items-center justify-center border border-red-100">
                  <Clock className="w-4 h-4" strokeWidth={1.5} />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 leading-tight">
                    Подробности действия
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono">
                    {activeItemForDetail.details.date_time}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveItemForDetail(null)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-md hover:bg-slate-100 cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-3 text-xs">
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/80 space-y-2">
                <div className="flex items-center justify-between border-b border-slate-200/60 pb-1.5">
                  <span className="text-slate-500">Действие:</span>
                  <span
                    className={cn(
                      "px-2 py-0.5 rounded text-[11px] font-semibold border",
                      BADGE_CLASSES[activeItemForDetail.badge_variant] || BADGE_CLASSES.slate
                    )}
                  >
                    {activeItemForDetail.details.action}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Склад / Участок:</span>
                  <span className="font-semibold text-slate-900">
                    {activeItemForDetail.details.store}
                  </span>
                </div>

                {activeItemForDetail.details.passport_code && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Номер партии:</span>
                    <span className="font-mono font-bold text-[#8B1D1D]">
                      Партия № {activeItemForDetail.details.passport_code}
                    </span>
                  </div>
                )}

                {activeItemForDetail.details.product_name && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Продукт:</span>
                    <span className="font-semibold text-slate-900">
                      {activeItemForDetail.details.product_name}
                    </span>
                  </div>
                )}

                {activeItemForDetail.details.qty && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Вес / количество:</span>
                    <span className="font-mono font-bold text-slate-900">
                      {activeItemForDetail.details.qty}
                    </span>
                  </div>
                )}

                {activeItemForDetail.details.state && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Состояние:</span>
                    <span className="font-semibold text-slate-800">
                      {activeItemForDetail.details.state}
                    </span>
                  </div>
                )}

                {(activeItemForDetail.details.from_location || activeItemForDetail.details.to_location) && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Маршрут:</span>
                    <span className="font-medium text-slate-800 flex items-center gap-1">
                      <span>{activeItemForDetail.details.from_location || "—"}</span>
                      <span className="text-slate-400">→</span>
                      <span>{activeItemForDetail.details.to_location || "—"}</span>
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-between border-t border-slate-200/60 pt-1.5">
                  <span className="text-slate-500">Сотрудник:</span>
                  <span className="font-medium text-slate-800 flex items-center gap-1">
                    <User className="w-3.5 h-3.5 text-slate-400" />
                    {activeItemForDetail.details.operator}
                  </span>
                </div>
              </div>

              {activeItemForDetail.details.notes && !activeItemForDetail.details.notes.startsWith("{") && (
                <div className="p-3 bg-amber-50/60 border border-amber-200/80 rounded-xl text-amber-900 text-[11px]">
                  <strong>Примечание:</strong> {activeItemForDetail.details.notes}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-5 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setActiveItemForDetail(null)}
                className="h-8 px-4 rounded-lg bg-[#8B1D1D] hover:bg-[#721717] text-white text-xs font-semibold cursor-pointer shadow-xs transition-colors"
              >
                Понятно
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
