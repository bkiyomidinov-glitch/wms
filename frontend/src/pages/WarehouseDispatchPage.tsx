import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  Clock,
  Eye,
  FileText,
  Package,
  Printer,
  RotateCw,
  Send,
  ShieldCheck,
  User,
} from "lucide-react";
import { ResponsibleSelect } from "@/components/common/ResponsibleSelect";
import { apiRequest, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { printPassportLabel, printPassportLabels } from "@/lib/printPassportLabel";
import {
  blockNonIntegerKeys,
  cn,
  formatDecimalInput,
  formatDushanbeDateTime,
  formatProductionDate,
  formatQty,
} from "@/lib/utils";
import type {
  DispatchGroupResult,
  PassportDispatchResult,
  PassportRead,
  Store,
  StorePassportInventorySummary,
} from "@/types/api";

const STATE_OPTIONS = [
  "Охлажденное",
  "Заморозка",
  "Свежее",
  "Копченое",
  "Сухое",
];

function isPieceBatch(p: { unit_name?: string | null }): boolean {
  return (p.unit_name || "").trim().toLowerCase() === "шт";
}

interface WaybillRowState {
  passport: PassportRead;
  included: boolean;
  qty: string;
  state: string;
}

interface NavDispatchState {
  waybillBatchNumber?: string;
  waybillPassports?: PassportRead[];
  singlePassport?: PassportRead;
  storeName?: string;
  storeCode?: string | null;
}

type WarehouseDispatchSuccess =
  | { kind: "single"; data: PassportDispatchResult }
  | { kind: "group"; data: DispatchGroupResult };

export function WarehouseDispatchPage() {
  const { storeId } = useParams<{ storeId: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();

  const batchParam = searchParams.get("batch") || "";
  const passportParam = searchParams.get("passport") || "";
  const navState = (location.state as NavDispatchState | null) || null;

  const isSingleMode = Boolean(passportParam || navState?.singlePassport);
  const waybillLabel = batchParam || navState?.waybillBatchNumber || "";

  const [toStoreId, setToStoreId] = useState<string>("");
  const [responsible, setResponsible] = useState<string>(user?.full_name || "");
  const [comment, setComment] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successState, setSuccessState] = useState<WarehouseDispatchSuccess | null>(null);
  const [printingSingle, setPrintingSingle] = useState(false);
  const [printingAll, setPrintingAll] = useState(false);

  // Destination stores only (from store is fixed by current warehouse)
  const { data: allDestinationStores = [] } = useQuery<Store[]>({
    queryKey: ["stores", "all-destinations"],
    queryFn: () => apiRequest<Store[]>("/api/v1/stores?include_all=true"),
  });

  // Fallback load store summary if page was opened/refreshed directly via URL
  const { data: storeSummary, isLoading: loadingSummary } = useQuery<StorePassportInventorySummary>({
    queryKey: ["passports", "store-summary", storeId],
    queryFn: () =>
      apiRequest<StorePassportInventorySummary>(`/api/v1/passports/store/${storeId}/summary`),
    enabled: Boolean(storeId),
  });

  // Single passport fallback lookup when opened in single mode
  const { data: fetchedSinglePassport, isLoading: loadingSingle } = useQuery<PassportRead>({
    queryKey: ["passports", "warehouse-dispatch-single", passportParam],
    queryFn: () =>
      apiRequest<PassportRead>(`/api/v1/passports/${encodeURIComponent(passportParam)}`),
    enabled: Boolean(passportParam && !navState?.singlePassport),
  });

  const targetStores = useMemo(
    () => allDestinationStores.filter((s) => s.is_active && s.id !== storeId),
    [allDestinationStores, storeId]
  );

  // Resolve source store display name strictly for breadcrumbs/header
  const storeName =
    navState?.storeName || storeSummary?.store_name || "Склад";

  // SINGLE BATCH MODE STATE (locked to one product/batch, no product picker)
  const activeSinglePassport: PassportRead | null = useMemo(() => {
    if (!isSingleMode) return null;
    if (navState?.singlePassport) return navState.singlePassport;
    if (fetchedSinglePassport) return fetchedSinglePassport;
    if (storeSummary && passportParam) {
      const all = storeSummary.products.flatMap((pr) => pr.passports || []);
      return all.find((p) => p.passport_code === passportParam) || null;
    }
    return null;
  }, [isSingleMode, navState?.singlePassport, fetchedSinglePassport, storeSummary, passportParam]);

  const [singleQty, setSingleQty] = useState<string>("");
  const [singleState, setSingleState] = useState<string>("Охлажденное");
  const [waybillRows, setWaybillRows] = useState<Record<string, WaybillRowState>>({});

  useEffect(() => {
    setWaybillRows({});
    setSingleQty("");
    setToStoreId("");
    setSuccessState(null);
    setErrorMessage(null);
  }, [isSingleMode, waybillLabel, passportParam]);

  useEffect(() => {
    if (!responsible && user?.full_name) {
      setResponsible(user.full_name);
    }
  }, [user?.full_name, responsible]);

  useEffect(() => {
    if (!isSingleMode || !activeSinglePassport) return;
    setSingleQty((prev) => prev || formatDecimalInput(activeSinglePassport.current_qty));
    setSingleState(activeSinglePassport.current_state || "Охлажденное");
  }, [isSingleMode, activeSinglePassport]);

  // WAYBILL MODE STATE (strictly products/batches from that waybill only)
  const waybillPassports = useMemo<PassportRead[]>(() => {
    if (isSingleMode) return [];
    if (navState?.waybillPassports && navState.waybillPassports.length > 0) {
      return navState.waybillPassports.filter(
        (p) =>
          (p.status === "IN_STOCK" || p.status === "IN_PRODUCTION") &&
          Number(p.current_qty) > 0
      );
    }
    if (!storeSummary || !waybillLabel) return [];
    const all = storeSummary.products.flatMap((pr) => pr.passports || []);
    return all
      .filter((p) => {
        const key = (p.batch_number || "").trim() || "Без накладной";
        return (
          key === waybillLabel &&
          (p.status === "IN_STOCK" || p.status === "IN_PRODUCTION") &&
          Number(p.current_qty) > 0
        );
      })
      .sort((a, b) => a.passport_code.localeCompare(b.passport_code, "ru", { numeric: true }));
  }, [isSingleMode, navState?.waybillPassports, storeSummary, waybillLabel]);

  useEffect(() => {
    if (isSingleMode || waybillPassports.length === 0) return;
    setWaybillRows((prev) => {
      if (Object.keys(prev).length > 0) return prev;
      const init: Record<string, WaybillRowState> = {};
      for (const p of waybillPassports) {
        init[p.id] = {
          passport: p,
          included: true,
          qty: formatDecimalInput(p.current_qty),
          state: p.current_state || "Охлажденное",
        };
      }
      return init;
    });
  }, [isSingleMode, waybillPassports]);

  const rowsList = useMemo(() => Object.values(waybillRows), [waybillRows]);
  const includedRows = useMemo(() => rowsList.filter((r) => r.included), [rowsList]);

  const toggleWaybillRow = (passportId: string) => {
    setWaybillRows((prev) => {
      const curr = prev[passportId];
      if (!curr) return prev;
      return {
        ...prev,
        [passportId]: { ...curr, included: !curr.included },
      };
    });
  };

  const toggleSelectAllWaybill = () => {
    const allSelected = rowsList.length > 0 && rowsList.every((r) => r.included);
    setWaybillRows((prev) => {
      const next: Record<string, WaybillRowState> = {};
      for (const [id, r] of Object.entries(prev)) {
        next[id] = { ...r, included: !allSelected };
      }
      return next;
    });
  };

  const updateWaybillRow = (
    passportId: string,
    patch: Partial<Pick<WaybillRowState, "qty" | "state">>
  ) => {
    setWaybillRows((prev) => {
      const curr = prev[passportId];
      if (!curr) return prev;
      return {
        ...prev,
        [passportId]: { ...curr, ...patch },
      };
    });
  };

  const waybillTotalByUnit = useMemo(() => {
    const map: Record<string, number> = {};
    for (const r of includedRows) {
      const u = r.passport.unit_name || "кг";
      const val = parseFloat(r.qty.replace(",", "."));
      const safe = Number.isNaN(val) || val < 0 ? 0 : val;
      map[u] = Math.round(((map[u] || 0) + safe) * 1000) / 1000;
    }
    return Object.entries(map).map(([u, sum]) => formatQty(sum, u));
  }, [includedRows]);

  const waybillValid = useMemo(() => {
    if (includedRows.length === 0) return false;
    return includedRows.every(({ passport, qty, state }) => {
      const val = parseFloat(qty.replace(",", "."));
      const max = Number(passport.current_qty);
      if (Number.isNaN(val) || val <= 0 || val > max + 0.0001) return false;
      if (isPieceBatch(passport) && !Number.isInteger(val)) return false;
      return Boolean(state.trim());
    });
  }, [includedRows]);

  const singleMaxQty = Number(activeSinglePassport?.current_qty || 0);
  const singleNumQty = parseFloat(singleQty.replace(",", "."));
  const singleIsPiece = activeSinglePassport ? isPieceBatch(activeSinglePassport) : false;
  const singleValid =
    Boolean(activeSinglePassport) &&
    !Number.isNaN(singleNumQty) &&
    singleNumQty > 0 &&
    singleNumQty <= singleMaxQty + 0.0001 &&
    (!singleIsPiece || Number.isInteger(singleNumQty)) &&
    Boolean(singleState.trim());

  const singleDispatchMutation = useMutation({
    mutationFn: async () => {
      if (!activeSinglePassport) throw new Error("Партия не найдена");
      if (!toStoreId) throw new Error("Выберите склад «Куда»");
      if (!singleValid) throw new Error("Проверьте количество и состояние партии");
      if (!responsible.trim()) throw new Error("Укажите ответственного (кто сдал)");

      return apiRequest<PassportDispatchResult>(
        `/api/v1/passports/${activeSinglePassport.id}/dispatch`,
        {
          method: "POST",
          body: JSON.stringify({
            target_store_id: toStoreId,
            send_qty: singleNumQty,
            state_at_dispatch: singleState.trim(),
            storage_responsible: responsible.trim(),
            notes: comment.trim() || undefined,
          }),
        }
      );
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setSuccessState({ kind: "single", data });
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error ? err.message : "Ошибка отправки"
      );
    },
  });

  const groupDispatchMutation = useMutation({
    mutationFn: async () => {
      if (!storeId) throw new Error("Склад не определен");
      if (!toStoreId) throw new Error("Выберите склад «Куда»");
      if (!waybillValid) throw new Error("Проверьте количество и состояние позиций накладной");
      if (!responsible.trim()) throw new Error("Укажите ответственного (кто сдал)");

      return apiRequest<DispatchGroupResult>("/api/v1/passports/dispatch-group", {
        method: "POST",
        body: JSON.stringify({
          from_store_id: storeId,
          to_store_id: toStoreId,
          storage_responsible: responsible.trim(),
          comment: comment.trim() || null,
          items: includedRows.map(({ passport, qty, state }) => ({
            passport_code: passport.passport_code,
            qty: Number(qty.replace(",", ".")),
            state: state.trim(),
          })),
        }),
      });
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setSuccessState({ kind: "group", data });
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error ? err.message : "Ошибка отправки накладной"
      );
    },
  });

  const handlePrintOne = async (p: PassportRead) => {
    if (printingSingle || printingAll) return;
    setPrintingSingle(true);
    try {
      await printPassportLabel(p);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Ошибка печати этикетки");
    } finally {
      setPrintingSingle(false);
    }
  };

  const handlePrintAll = async (list: PassportRead[]) => {
    if (printingAll || printingSingle || list.length === 0) return;
    setPrintingAll(true);
    try {
      await printPassportLabels(list);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Ошибка печати этикеток");
    } finally {
      setPrintingAll(false);
    }
  };

  // =========================================================================
  // SUCCESS SCREEN
  // =========================================================================
  if (successState) {
    if (successState.kind === "single") {
      const res = successState.data;
      const dispatched = res.dispatched_passport;
      const parentCode =
        dispatched.parent_passport_code || res.parent_passport?.passport_code || null;

      return (
        <div className="max-w-lg mx-auto py-4 sm:py-6">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs text-center space-y-5">
            <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-9 h-9" />
            </div>

            <div className="space-y-1">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
                Отправка успешно оформлена
              </h1>
              <p className="text-sm text-slate-500">
                {res.split_occurred
                  ? "Выделена новая партия в пути"
                  : "Партия целиком передана в путь"}
              </p>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-1.5">
              {parentCode ? (
                <div className="flex flex-wrap items-center justify-center gap-2 text-sm sm:text-base font-bold text-slate-900">
                  <span className="text-slate-600">Было: Партия № {parentCode}</span>
                  <ArrowRight className="w-4 h-4 text-[#8B1D1D] shrink-0" />
                  <span className="text-[#8B1D1D]">
                    Новая: Партия № {dispatched.passport_code}
                  </span>
                </div>
              ) : (
                <div className="text-base sm:text-lg font-extrabold text-slate-900">
                  Партия № {dispatched.passport_code} →{" "}
                  {dispatched.pending_target_store_name || "Целевой склад"}
                </div>
              )}

              {res.split_occurred &&
                res.remaining_qty_in_parent !== null &&
                res.remaining_qty_in_parent !== undefined && (
                  <div className="text-xs font-semibold text-amber-800 pt-1">
                    Остаток на складе по партии № {parentCode}:{" "}
                    {formatQty(res.remaining_qty_in_parent, dispatched.unit_name)}
                  </div>
                )}
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-left space-y-2 text-sm">
              <div className="flex items-start justify-between gap-2">
                <span className="text-slate-500">Товар:</span>
                <span className="font-bold text-slate-900 text-right">
                  {dispatched.product_name}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Отправлено:</span>
                <span className="font-bold text-[#8B1D1D]">
                  {formatQty(dispatched.current_qty, dispatched.unit_name)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Куда:</span>
                <span className="font-semibold text-slate-800 text-right">
                  {dispatched.pending_target_store_name || "—"}
                </span>
              </div>
            </div>

            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                disabled={printingSingle}
                onClick={() => handlePrintOne(dispatched)}
                className="w-full h-12 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 cursor-pointer"
              >
                {printingSingle ? (
                  <RotateCw className="w-5 h-5 animate-spin" />
                ) : (
                  <Printer className="w-5 h-5" />
                )}
                Печать этикетки
              </button>

              <button
                type="button"
                onClick={() =>
                  navigate(`/passports/${encodeURIComponent(dispatched.passport_code)}`)
                }
                className="w-full h-12 rounded-xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-semibold text-base flex items-center justify-center gap-2 cursor-pointer"
              >
                <Eye className="w-5 h-5" />
                Открыть паспорт
              </button>

              <button
                type="button"
                onClick={() => navigate(`/warehouses/${storeId}`)}
                className="w-full h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-base cursor-pointer"
              >
                Вернуться на склад
              </button>
            </div>
          </div>
        </div>
      );
    }

    const groupRes = successState.data;
    const dg = groupRes.dispatch_group;
    return (
      <div className="max-w-lg mx-auto py-4 sm:py-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
          <div className="text-center space-y-2">
            <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-9 h-9" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
              Отправка успешно оформлена
            </h1>
            {dg && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 space-y-1">
                <div className="font-mono font-extrabold text-lg text-emerald-900">
                  {dg.group_code}
                </div>
                <div className="text-xs sm:text-sm font-semibold text-emerald-800">
                  Куда: {dg.to_store_name}
                </div>
                <div className="text-xs text-emerald-700">
                  Позиций: {groupRes.total_items} • Отправлено в путь
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
            {groupRes.dispatched_passports.map((p) => (
              <div
                key={p.id}
                className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-bold text-slate-900 text-sm">
                      Партия № {p.passport_code}
                    </span>
                    {p.parent_passport_code && (
                      <span className="text-[11px] font-medium text-slate-500">
                        (из № {p.parent_passport_code})
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-medium text-slate-700 truncate mt-0.5">
                    {p.product_name}
                  </div>
                  <div className="text-xs font-bold text-[#8B1D1D] mt-0.5">
                    {formatQty(p.current_qty, p.unit_name)} • {p.current_state}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handlePrintOne(p)}
                    className="h-9 px-2.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                    title="Печать этикетки"
                  >
                    <Printer className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(`/passports/${encodeURIComponent(p.passport_code)}`)
                    }
                    className="h-9 px-2.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                    title="Открыть паспорт"
                  >
                    <Eye className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              disabled={printingAll}
              onClick={() => handlePrintAll(groupRes.dispatched_passports)}
              className="w-full h-12 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {printingAll ? (
                <RotateCw className="w-5 h-5 animate-spin" />
              ) : (
                <Printer className="w-5 h-5" />
              )}
              Печать всех этикеток ({groupRes.dispatched_passports.length})
            </button>

            <button
              type="button"
              onClick={() => navigate(`/warehouses/${storeId}`)}
              className="w-full h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-base cursor-pointer"
            >
              Вернуться на склад
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isLoadingData =
    (isSingleMode && loadingSingle && !activeSinglePassport) ||
    (!isSingleMode && loadingSummary && waybillPassports.length === 0);

  return (
    <div className="max-w-3xl mx-auto space-y-4 pb-8">
      {/* Breadcrumbs */}
      <nav className="flex items-center gap-1.5 text-xs text-slate-500 flex-wrap">
        <Link to="/warehouses" className="hover:text-[#8B1D1D] font-medium transition-colors">
          Склады
        </Link>
        <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
        <Link
          to={`/warehouses/${storeId}`}
          className="hover:text-[#8B1D1D] font-medium transition-colors"
        >
          {storeName}
        </Link>
        <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
        <span className="font-semibold text-slate-900">
          {isSingleMode
            ? `Отправка партии № ${activeSinglePassport?.passport_code || passportParam}`
            : `Отправка накладной ${waybillLabel}`}
        </span>
      </nav>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={() => navigate(`/warehouses/${storeId}`)}
          className="h-10 px-3 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold text-sm flex items-center gap-1.5 cursor-pointer self-start shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
          Назад на склад
        </button>

        <div className="min-w-0 flex-1">
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 flex items-center gap-2 leading-tight">
            {isSingleMode ? (
              <Package className="w-5 h-5 text-[#8B1D1D] shrink-0" />
            ) : (
              <FileText className="w-5 h-5 text-[#8B1D1D] shrink-0" />
            )}
            <span className="truncate">
              {isSingleMode
                ? `Отправка партии № ${activeSinglePassport?.passport_code || passportParam}`
                : `Отправка по накладной ${waybillLabel || ""}`}
            </span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {isSingleMode
              ? "Выберите целевой склад назначения и укажите количество к отправке"
              : "Отображаются только позиции выбранной накладной — укажите целевой склад назначения"}
          </p>
        </div>
      </div>

      {errorMessage && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-3 rounded-xl text-sm flex items-start gap-2">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {isLoadingData ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-500">
          <RotateCw className="w-6 h-6 animate-spin mx-auto mb-2 text-[#8B1D1D]" />
          Загрузка позиций к отправке...
        </div>
      ) : isSingleMode ? (
        !activeSinglePassport ? (
          <div className="bg-white border border-red-200 rounded-2xl p-8 text-center space-y-3">
            <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
            <div className="text-sm font-bold text-slate-900">
              Партия № {passportParam} недоступна или уже отправлена
            </div>
            <button
              type="button"
              onClick={() => navigate(`/warehouses/${storeId}`)}
              className="h-10 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-sm font-semibold cursor-pointer"
            >
              Вернуться на склад
            </button>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setErrorMessage(null);
              singleDispatchMutation.mutate();
            }}
            className="space-y-4"
          >
            {/* ONLY Target Store Card (NO "Откуда" selector) */}
            <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1.5 shadow-xs">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                <Send className="w-3.5 h-3.5 text-[#8B1D1D]" />
                Куда (целевой склад) →
              </label>
              <select
                value={toStoreId}
                onChange={(e) => setToStoreId(e.target.value)}
                required
                className={cn(
                  "w-full h-11 px-3 bg-white border rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]",
                  !toStoreId ? "border-amber-400 ring-2 ring-amber-100" : "border-slate-300"
                )}
              >
                <option value="">-- Выберите целевой склад --</option>
                {targetStores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.code ? `(${s.code})` : ""}
                  </option>
                ))}
              </select>
            </div>

            {/* Locked Single Product Card (NO picker / NO changing product) */}
            <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4 shadow-xs">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-slate-900 text-sm">
                      Партия № {activeSinglePassport.passport_code}
                    </span>
                    {activeSinglePassport.batch_number && (
                      <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-600">
                        {activeSinglePassport.batch_number}
                      </span>
                    )}
                  </div>
                  <div className="text-sm font-bold text-slate-900">
                    {activeSinglePassport.product_name}
                  </div>
                  <div className="text-xs text-slate-500">
                    Выработка: {formatProductionDate(activeSinglePassport.production_date)}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[11px] text-slate-500">Доступно</div>
                  <div className="font-mono font-extrabold text-base text-[#8B1D1D]">
                    {formatQty(singleMaxQty, activeSinglePassport.unit_name)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-600 uppercase tracking-wide">
                    <span>Сколько ({activeSinglePassport.unit_name})</span>
                    <button
                      type="button"
                      onClick={() => setSingleQty(formatDecimalInput(singleMaxQty))}
                      className="text-[#8B1D1D] font-bold normal-case cursor-pointer"
                    >
                      Всё ({formatQty(singleMaxQty)})
                    </button>
                  </div>
                  <input
                    type="number"
                    inputMode={singleIsPiece ? "numeric" : "decimal"}
                    step={singleIsPiece ? "1" : "any"}
                    min={singleIsPiece ? "1" : "0.001"}
                    max={singleMaxQty}
                    required
                    value={singleQty}
                    onKeyDown={singleIsPiece ? blockNonIntegerKeys : undefined}
                    onChange={(e) => setSingleQty(e.target.value)}
                    className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold uppercase tracking-wide text-slate-600 block">
                    Состояние при отправке
                  </label>
                  <select
                    value={singleState}
                    onChange={(e) => setSingleState(e.target.value)}
                    className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                  >
                    {(STATE_OPTIONS.includes(singleState)
                      ? STATE_OPTIONS
                      : [singleState, ...STATE_OPTIONS]
                    ).map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                <div className="space-y-1">
                  <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                    <User className="w-3.5 h-3.5 text-slate-400" />
                    Ответственный (кто сдал)
                  </label>
                  <ResponsibleSelect value={responsible} onChange={setResponsible} />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                    Комментарий к отправке
                  </label>
                  <input
                    type="text"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder="Рейс, примечание..."
                    className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm">
                <span className="text-slate-600 font-medium">Общий объём отправки:</span>
                <span className="font-mono font-extrabold text-[#8B1D1D]">
                  {singleValid ? formatQty(singleNumQty, activeSinglePassport.unit_name) : "0"}
                </span>
              </div>

              <button
                type="submit"
                disabled={
                  singleDispatchMutation.isPending ||
                  !singleValid ||
                  !toStoreId ||
                  !responsible.trim()
                }
                className="w-full h-12 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                {singleDispatchMutation.isPending ? (
                  <>
                    <RotateCw className="w-5 h-5 animate-spin" />
                    Оформление отправки...
                  </>
                ) : (
                  <>
                    <Send className="w-5 h-5" />
                    Отправить
                  </>
                )}
              </button>
            </div>
          </form>
        )
      ) : waybillPassports.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-3">
          <FileText className="w-8 h-8 text-slate-300 mx-auto" />
          <div className="text-sm font-bold text-slate-900">
            По накладной «{waybillLabel}» на складе нет активных остатков
          </div>
          <button
            type="button"
            onClick={() => navigate(`/warehouses/${storeId}`)}
            className="h-10 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-sm font-semibold cursor-pointer"
          >
            Вернуться на склад
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setErrorMessage(null);
            groupDispatchMutation.mutate();
          }}
          className="space-y-4"
        >
          {/* ONLY Target Store Card (NO "Откуда" selector) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-1.5 shadow-xs">
            <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
              <Send className="w-3.5 h-3.5 text-[#8B1D1D]" />
              Куда (целевой склад) →
            </label>
            <select
              value={toStoreId}
              onChange={(e) => setToStoreId(e.target.value)}
              required
              className={cn(
                "w-full h-11 px-3 bg-white border rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]",
                !toStoreId ? "border-amber-400 ring-2 ring-amber-100" : "border-slate-300"
              )}
            >
              <option value="">-- Выберите целевой склад --</option>
              {targetStores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.code ? `(${s.code})` : ""}
                </option>
              ))}
            </select>
          </div>

          {/* ONLY Products from this Waybill (NO unrelated warehouse search / other batches) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3.5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                Позиции накладной {waybillLabel}: {includedRows.length} из {rowsList.length}
              </span>

              <div className="flex items-center gap-2">
                {waybillTotalByUnit.length > 0 && (
                  <span className="text-xs font-bold text-[#8B1D1D]">
                    {waybillTotalByUnit.join(" + ")}
                  </span>
                )}
                {rowsList.length > 1 && (
                  <button
                    type="button"
                    onClick={toggleSelectAllWaybill}
                    className="h-8 px-2.5 rounded-lg bg-[#8B1D1D]/10 hover:bg-[#8B1D1D]/15 text-[#8B1D1D] text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                    {rowsList.every((r) => r.included) ? "Снять все" : "Выбрать все"}
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-3">
              {rowsList.map(({ passport, included, qty, state }) => {
                const max = Number(passport.current_qty);
                const isPiece = isPieceBatch(passport);
                const val = parseFloat(qty.replace(",", "."));
                const rowErr =
                  included && (Number.isNaN(val) || val <= 0)
                    ? "Количество > 0"
                    : included && val > max + 0.0001
                      ? `Макс. ${formatQty(max, passport.unit_name)}`
                      : included && isPiece && !Number.isInteger(val)
                        ? "Только целое число"
                        : null;

                const stateChoices = STATE_OPTIONS.includes(state)
                  ? STATE_OPTIONS
                  : [state, ...STATE_OPTIONS];

                return (
                  <div
                    key={passport.id}
                    className={cn(
                      "rounded-xl border p-3.5 space-y-2.5 transition-colors",
                      !included
                        ? "border-slate-200 bg-slate-50/40 opacity-60"
                        : rowErr
                          ? "border-red-300 bg-red-50/40"
                          : "border-slate-200 bg-slate-50/60"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2.5 min-w-0">
                        {rowsList.length > 1 && (
                          <button
                            type="button"
                            onClick={() => toggleWaybillRow(passport.id)}
                            className={cn(
                              "w-6 h-6 mt-0.5 rounded-md border flex items-center justify-center shrink-0 transition-colors cursor-pointer",
                              included
                                ? "bg-[#8B1D1D] border-[#8B1D1D] text-white"
                                : "bg-white border-slate-300"
                            )}
                            title={included ? "Исключить позицию" : "Включить позицию"}
                          >
                            {included && <Check className="w-4 h-4 stroke-[2.5]" />}
                          </button>
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-bold text-slate-900 text-sm">
                              Партия № {passport.passport_code}
                            </span>
                            <span className="text-xs text-slate-500">
                              (ост. {formatQty(max, passport.unit_name)})
                            </span>
                          </div>
                          <div className="text-sm font-semibold text-slate-800 break-words mt-0.5">
                            {passport.product_name}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 mt-1">
                            <span className="inline-flex items-center gap-1 font-mono text-slate-700">
                              <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                              {formatDushanbeDateTime(passport.arrived_at_store_at || passport.created_at)}
                            </span>
                            <span>Выработка: {formatProductionDate(passport.production_date)}</span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {included && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                            <span>Сколько ({passport.unit_name})</span>
                            <button
                              type="button"
                              onClick={() =>
                                updateWaybillRow(passport.id, { qty: formatDecimalInput(max) })
                              }
                              className="text-[#8B1D1D] font-bold cursor-pointer"
                            >
                              Всё ({formatQty(max)})
                            </button>
                          </div>
                          <input
                            type="number"
                            inputMode={isPiece ? "numeric" : "decimal"}
                            step={isPiece ? "1" : "any"}
                            min={isPiece ? "1" : "0.001"}
                            max={max}
                            value={qty}
                            onKeyDown={isPiece ? blockNonIntegerKeys : undefined}
                            onChange={(e) =>
                              updateWaybillRow(passport.id, { qty: e.target.value })
                            }
                            className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-slate-500 block">
                            Состояние при отправке
                          </label>
                          <select
                            value={state}
                            onChange={(e) =>
                              updateWaybillRow(passport.id, { state: e.target.value })
                            }
                            className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                          >
                            {stateChoices.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}

                    {rowErr && <div className="text-xs font-semibold text-red-600">{rowErr}</div>}
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
              <div className="space-y-1">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-slate-400" />
                  Ответственный (кто сдал)
                </label>
                <ResponsibleSelect value={responsible} onChange={setResponsible} />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  Комментарий к отправке
                </label>
                <input
                  type="text"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Рейс, примечание..."
                  className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm">
              <span className="text-slate-600 font-medium">
                Общий объём отправки ({includedRows.length} поз.):
              </span>
              <span className="font-mono font-extrabold text-[#8B1D1D]">
                {waybillTotalByUnit.length > 0 ? waybillTotalByUnit.join(" + ") : "0"}
              </span>
            </div>

            <button
              type="submit"
              disabled={
                groupDispatchMutation.isPending ||
                !waybillValid ||
                !toStoreId ||
                !responsible.trim()
              }
              className="w-full h-12 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              {groupDispatchMutation.isPending ? (
                <>
                  <RotateCw className="w-5 h-5 animate-spin" />
                  Оформление отправки...
                </>
              ) : (
                <>
                  <Send className="w-5 h-5" />
                  Отправить
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
