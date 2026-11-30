import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  CheckCircle2,
  Eye,
  Layers,
  Package,
  Printer,
  RotateCw,
  ShieldCheck,
  User,
  Warehouse,
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { apiRequest } from "@/lib/api";
import { printPassportLabels } from "@/lib/printPassportLabel";
import { cn, formatDushanbeTimeShort, formatQty } from "@/lib/utils";
import type { DispatchGroupBrief, PassportRead } from "@/types/api";

function summarizeUnits(items: PassportRead[]): string {
  const map: Record<string, number> = {};
  for (const p of items) {
    const u = p.unit_name || "кг";
    map[u] = Math.round(((map[u] || 0) + Number(p.current_qty || 0)) * 1000) / 1000;
  }
  return Object.entries(map)
    .map(([u, total]) => formatQty(total, u))
    .join(", ");
}

function pluralPositions(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} позиция`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} позиции`;
  return `${count} позиций`;
}

export function PendingReceiptsPage() {
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const {
    data: pendingList = [],
    isLoading,
    isRefetching,
    refetch,
  } = useQuery<PassportRead[]>({
    queryKey: ["passports", "pending-receipts"],
    queryFn: () => apiRequest<PassportRead[]>("/api/v1/passports/pending-receipts"),
    refetchInterval: 15_000,
  });

  // Build ordered render units (groups or standalone passports) so a group is never split across pages
  const orderedUnits = useMemo(() => {
    const storesMap: Record<
      string,
      {
        storeName: string;
        dispatchGroups: { meta: DispatchGroupBrief; items: PassportRead[] }[];
        singleItems: PassportRead[];
        totalCount: number;
      }
    > = {};
    const dgMapByStore: Record<
      string,
      Record<string, { meta: DispatchGroupBrief; items: PassportRead[] }>
    > = {};

    for (const p of pendingList) {
      const storeKey = p.pending_target_store_id || "unknown";
      const storeName = p.pending_target_store_name || "Целевой склад";
      if (!storesMap[storeKey]) {
        storesMap[storeKey] = {
          storeName,
          dispatchGroups: [],
          singleItems: [],
          totalCount: 0,
        };
        dgMapByStore[storeKey] = {};
      }
      storesMap[storeKey].totalCount += 1;

      if (p.dispatch_group_id && p.dispatch_group) {
        const dgId = p.dispatch_group_id;
        if (!dgMapByStore[storeKey][dgId]) {
          const entry = { meta: p.dispatch_group, items: [] as PassportRead[] };
          dgMapByStore[storeKey][dgId] = entry;
          storesMap[storeKey].dispatchGroups.push(entry);
        }
        dgMapByStore[storeKey][dgId].items.push(p);
      } else {
        storesMap[storeKey].singleItems.push(p);
      }
    }

    type PendingUnit =
      | {
          kind: "group";
          storeKey: string;
          storeName: string;
          storeTotalCount: number;
          dg: { meta: DispatchGroupBrief; items: PassportRead[] };
        }
      | {
          kind: "single";
          storeKey: string;
          storeName: string;
          storeTotalCount: number;
          item: PassportRead;
        };

    const units: PendingUnit[] = [];
    for (const [storeKey, store] of Object.entries(storesMap)) {
      for (const dg of store.dispatchGroups) {
        units.push({
          kind: "group",
          storeKey,
          storeName: store.storeName,
          storeTotalCount: store.totalCount,
          dg,
        });
      }
      for (const item of store.singleItems) {
        units.push({
          kind: "single",
          storeKey,
          storeName: store.storeName,
          storeTotalCount: store.totalCount,
          item,
        });
      }
    }
    return units;
  }, [pendingList]);

  const groupedByTargetStore = useMemo(() => {
    const start = (page - 1) * pageSize;
    const pageUnits = orderedUnits.slice(start, start + pageSize);

    const out: {
      storeName: string;
      totalCount: number;
      dispatchGroups: { meta: DispatchGroupBrief; items: PassportRead[] }[];
      singleItems: PassportRead[];
    }[] = [];
    const byStoreKey: Record<string, (typeof out)[number]> = {};

    for (const u of pageUnits) {
      if (!byStoreKey[u.storeKey]) {
        const bucket = {
          storeName: u.storeName,
          totalCount: u.storeTotalCount,
          dispatchGroups: [],
          singleItems: [],
        };
        byStoreKey[u.storeKey] = bucket;
        out.push(bucket);
      }
      if (u.kind === "group") {
        byStoreKey[u.storeKey].dispatchGroups.push(u.dg);
      } else {
        byStoreKey[u.storeKey].singleItems.push(u.item);
      }
    }
    return out;
  }, [orderedUnits, page]);

  const renderPassportRow = (item: PassportRead, compact = false) => {
    const lastEvent =
      item.events && item.events.length > 0
        ? item.events[item.events.length - 1]
        : null;
    const senderName =
      lastEvent?.operator_name_snapshot || item.current_storage_responsible || "Оператор";
    const dispatchTime = lastEvent?.registered_at
      ? formatDushanbeTimeShort(lastEvent.registered_at)
      : null;

    return (
      <div
        key={item.id}
        className={cn(
          "hover:bg-slate-50/70 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs",
          compact ? "p-3.5 sm:px-4 bg-white" : "p-3.5 sm:p-4 sm:px-5"
        )}
      >
        {/* Left: Code, Product, Weight */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate(`/passports/${encodeURIComponent(item.passport_code)}`)}
            className="self-start shrink-0 font-mono font-bold text-xs px-2.5 py-1 rounded-lg bg-[#8B1D1D]/10 text-[#8B1D1D] border border-[#8B1D1D]/20 hover:bg-[#8B1D1D] hover:text-white transition-colors cursor-pointer text-left flex items-center gap-1.5"
            title="Посмотреть паспорт партии"
          >
            <Eye className="w-3 h-3 opacity-70" />
            <span>Партия № {item.passport_code}</span>
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => navigate(`/passports/${encodeURIComponent(item.passport_code)}`)}
                className="font-semibold text-slate-900 text-sm hover:text-[#8B1D1D] transition-colors cursor-pointer text-left hover:underline"
                title="Посмотреть паспорт партии"
              >
                {item.product_name}
              </button>
              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px]">
                {item.current_state || "Охлажденное"}
              </span>
            </div>
            {!compact && (
              <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-1 flex-wrap">
                <span>
                  Откуда: <strong className="text-slate-700">{item.current_store_name || "ССП"}</strong>
                </span>
                <span>•</span>
                <span className="flex items-center gap-1">
                  <User className="w-3 h-3 text-slate-400 inline" />
                  Отправил: <strong className="text-slate-700">{senderName}</strong>
                  {dispatchTime && ` • ${dispatchTime}`}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Right: Quantity & Action */}
        <div className="flex items-center justify-between md:justify-end gap-3 sm:gap-4 shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-slate-100">
          <div className="text-left md:text-right">
            {!compact && <div className="text-[11px] text-slate-500">Вес к приемке</div>}
            <div className="font-mono font-bold text-slate-900 text-sm md:text-base">
              {formatQty(item.current_qty, item.unit_name)}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigate(`/passports/${encodeURIComponent(item.passport_code)}`)}
              className="h-10 sm:h-9 px-3 bg-white hover:bg-slate-50 text-slate-700 font-medium border border-slate-200 rounded-xl sm:rounded-lg text-xs shadow-2xs transition-colors flex items-center gap-1.5 cursor-pointer"
              title="Открыть паспорт партии"
            >
              <Eye className="w-3.5 h-3.5 text-slate-500" />
              <span className="hidden sm:inline">Паспорт</span>
            </button>

            <button
              type="button"
              onClick={() => navigate(`/terminal/receive?passportId=${item.id}`)}
              className={cn(
                "h-10 sm:h-9 font-bold rounded-xl sm:rounded-lg transition-all flex items-center gap-1.5 cursor-pointer text-xs",
                compact
                  ? "px-3.5 bg-white hover:bg-slate-50 text-[#8B1D1D] border border-[#8B1D1D]/30 shadow-2xs"
                  : "px-4 bg-[#8B1D1D] hover:bg-[#721717] text-white shadow-xs hover:shadow"
              )}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Принять</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5 max-w-6xl mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-slate-900">
              Ожидает принятия
            </h1>
            {pendingList.length > 0 && (
              <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-[#8B1D1D] text-white">
                {pendingList.length}
              </span>
            )}
          </div>
          <p className="text-xs md:text-sm text-slate-500 mt-1">
            Входящие партии сырья и полуфабрикатов, требующие фактической приемки
          </p>
        </div>

        <button
          type="button"
          onClick={() => refetch()}
          disabled={isLoading || isRefetching}
          className="h-10 sm:h-9 inline-flex items-center justify-center gap-1.5 px-3.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl sm:rounded-lg hover:bg-slate-50 transition-colors self-start sm:self-auto cursor-pointer"
        >
          <RotateCw className={cn("w-3.5 h-3.5 text-slate-500", isRefetching && "animate-spin")} />
          <span>Обновить</span>
        </button>
      </div>

      {/* Main Content */}
      {isLoading ? (
        <div className="p-12 text-center text-slate-400 text-sm">
          Загрузка входящих отправлений...
        </div>
      ) : pendingList.length === 0 ? (
        <div className="p-8 sm:p-12 text-center bg-white rounded-2xl border border-slate-200 shadow-2xs space-y-3">
          <div className="w-12 h-12 mx-auto rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="w-6 h-6 stroke-[1.5]" />
          </div>
          <h3 className="text-sm font-semibold text-slate-800">
            Нет входящих отправок
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Все отправленные партии уже приняты на целевых складах.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {groupedByTargetStore.map((storeGroup) => (
            <div
              key={storeGroup.storeName}
              className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden"
            >
              {/* Target Store Header */}
              <div className="px-4 sm:px-5 py-3.5 bg-slate-50 border-b border-slate-200/80 flex items-center justify-between">
                <div className="flex items-center gap-2 min-w-0">
                  <Warehouse className="w-4 h-4 text-slate-600 stroke-[1.5] shrink-0" />
                  <span className="text-xs md:text-sm font-bold text-slate-900 truncate">
                    {storeGroup.storeName}
                  </span>
                  <span className="text-xs font-semibold text-slate-500 bg-white px-2 py-0.5 rounded-full border border-slate-200 shrink-0">
                    {storeGroup.totalCount}
                  </span>
                </div>
                <span className="text-[11px] text-slate-500 hidden sm:inline shrink-0">
                  Принимающий склад
                </span>
              </div>

              {/* Grouped Dispatch Cards */}
              {storeGroup.dispatchGroups.length > 0 && (
                <div className="p-3 sm:p-4 space-y-3.5 bg-slate-50/40 border-b border-slate-100">
                  {storeGroup.dispatchGroups.map((dg) => {
                    const qtySummary = summarizeUnits(dg.items);
                    return (
                      <div
                        key={dg.meta.id}
                        className="rounded-xl border border-slate-200 bg-white shadow-2xs overflow-hidden"
                      >
                        <div className="p-3.5 sm:px-4 bg-slate-50/80 border-b border-slate-200/80 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-[#8B1D1D] text-white font-mono font-bold text-xs">
                                <Layers className="w-3 h-3" />
                                Отправка № {dg.meta.group_code}
                              </span>
                              <span className="font-semibold text-slate-800">
                                Откуда: {dg.meta.from_store_name}
                              </span>
                              <span className="text-slate-600">
                                • {dg.meta.sent_by_name} • {formatDushanbeTimeShort(dg.meta.created_at)}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-2 flex-wrap">
                              <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                                <Package className="w-3 h-3 text-slate-400" />
                                {pluralPositions(dg.items.length)} • {qtySummary}
                              </span>
                              {dg.meta.comment && <span>• {dg.meta.comment}</span>}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0 w-full md:w-auto">
                            <button
                              type="button"
                              onClick={() => printPassportLabels(dg.items)}
                              className="h-10 sm:h-9 px-3 rounded-xl sm:rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold shadow-2xs flex items-center justify-center gap-1.5 cursor-pointer text-xs transition-colors"
                            >
                              <Printer className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">Этикетки ({dg.items.length})</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                navigate(`/pending/accept-group/${dg.meta.id}`)
                              }
                              className="h-10 sm:h-9 px-3.5 rounded-xl sm:rounded-lg bg-[#8B1D1D] hover:bg-[#721717] text-white font-bold shadow-xs flex items-center justify-center gap-1.5 cursor-pointer text-xs transition-colors"
                            >
                              <ShieldCheck className="w-4 h-4 shrink-0" />
                              <span className="truncate">Принять все ({dg.items.length})</span>
                            </button>
                          </div>
                        </div>

                        <div className="divide-y divide-slate-100">
                          {dg.items.map((item) => renderPassportRow(item, true))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Ungrouped Single Items */}
              {storeGroup.singleItems.length > 0 && (
                <div className="divide-y divide-slate-100">
                  {storeGroup.singleItems.map((item) => renderPassportRow(item, false))}
                </div>
              )}
            </div>
          ))}
          {orderedUnits.length > pageSize && (
            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
              <PaginationControls
                currentPage={page}
                totalItems={orderedUnits.length}
                pageSize={pageSize}
                onPageChange={setPage}
                itemName="отправок"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
