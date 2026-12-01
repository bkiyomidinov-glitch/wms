import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import {
  ArrowLeft,
  Calendar,
  ChefHat,
  ChevronRight,
  Eye,
  FileText,
  Layers,
  MapPin,
  Printer,
  Route,
  Scale,
  Send,
  ShieldCheck,
  Truck,
  UserCheck,
  Warehouse,
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { apiRequest } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { printWaybillLabel } from "@/lib/printPassportLabel";
import {
  cn,
  formatDushanbeDateTime,
  formatProductionDate,
  formatQty,
} from "@/lib/utils";
import type { PassportRead, WaybillPassportRead } from "@/types/api";

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  IN_STOCK: {
    label: "На складе",
    cls: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  IN_PRODUCTION: {
    label: "В производстве",
    cls: "bg-blue-50 text-blue-700 border-blue-200",
  },
  IN_TRANSIT: {
    label: "В пути",
    cls: "bg-amber-50 text-amber-700 border-amber-200",
  },
  PROCESSED: {
    label: "Переработан",
    cls: "bg-purple-50 text-purple-700 border-purple-200",
  },
  DEPLETED: {
    label: "Исчерпан",
    cls: "bg-slate-100 text-slate-500 border-slate-200",
  },
  SHIPPED: {
    label: "Отгружен",
    cls: "bg-slate-100 text-slate-700 border-slate-300",
  },
};

const EVENT_TYPE_MAP: Record<string, { label: string; cls: string }> = {
  INITIAL_RECEIPT: {
    label: "Первичная приемка",
    cls: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  DISPATCH: {
    label: "Отправка со склада",
    cls: "bg-blue-50 text-blue-700 border-blue-200",
  },
  ACCEPT_RECEIPT: {
    label: "Приемка на складе",
    cls: "bg-teal-50 text-teal-700 border-teal-200",
  },
  SPLIT_OUT: {
    label: "Отделение веса",
    cls: "bg-amber-50 text-amber-700 border-amber-200",
  },
  PROCESSING_CONSUME: {
    label: "Списание в переработку",
    cls: "bg-purple-50 text-purple-700 border-purple-200",
  },
  PROCESSING_PRODUCE: {
    label: "Выпуск продукции",
    cls: "bg-indigo-50 text-indigo-700 border-indigo-200",
  },
  SHIPMENT: {
    label: "Отгрузка покупателю",
    cls: "bg-slate-100 text-slate-700 border-slate-300",
  },
};

export function WaybillDetailPage() {
  const { batchNumber } = useParams<{ batchNumber: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const decodedBatch = batchNumber ? decodeURIComponent(batchNumber) : "";

  const [activeTab, setActiveTab] = useState<"passport" | "history">("passport");
  const [printing, setPrinting] = useState(false);
  const [eventsPage, setEventsPage] = useState(1);
  const eventsPageSize = 15;

  useEffect(() => {
    setEventsPage(1);
  }, [decodedBatch]);

  const {
    data: waybill,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["waybill-passport", decodedBatch],
    queryFn: () =>
      apiRequest<WaybillPassportRead>(
        `/api/v1/passports/waybill-passport?batch_number=${encodeURIComponent(decodedBatch)}`
      ),
    enabled: Boolean(decodedBatch),
  });

  const canInbound =
    user?.role === "SUPER_ADMIN" ||
    user?.role === "DIRECTOR" ||
    Boolean(user?.permissions?.can_inbound);
  const canOutbound =
    user?.role === "SUPER_ADMIN" ||
    user?.role === "DIRECTOR" ||
    Boolean(user?.permissions?.can_outbound);
  const canProcess =
    user?.role === "SUPER_ADMIN" ||
    user?.role === "DIRECTOR" ||
    Boolean(user?.permissions?.can_process);

  const activeTotalStrings = useMemo(() => {
    if (!waybill?.totals_by_unit) return [];
    return Object.entries(waybill.totals_by_unit).map(([u, val]) => formatQty(val, u));
  }, [waybill?.totals_by_unit]);

  // If all active passports in this waybill reside on a single store, allow one-click "Отправить накладную"
  const singleDispatchStoreId = useMemo(() => {
    if (!waybill) return null;
    const activeItems = waybill.passports.filter(
      (p) =>
        (p.status === "IN_STOCK" || p.status === "IN_PRODUCTION") &&
        Number(p.current_qty) > 0
    );
    if (activeItems.length === 0) return null;
    const storeIds = new Set(activeItems.map((p) => p.current_store_id));
    if (storeIds.size !== 1) return null;
    return activeItems[0].current_store_id;
  }, [waybill]);

  const handlePrint = async () => {
    if (!waybill || printing) return;
    setPrinting(true);
    try {
      await printWaybillLabel(waybill);
    } finally {
      setPrinting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="p-16 text-center text-slate-400 text-sm">
        Загрузка паспорта накладной...
      </div>
    );
  }

  if (isError || !waybill) {
    return (
      <div className="max-w-3xl mx-auto space-y-4">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Назад</span>
        </button>
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-sm text-rose-600">
          Накладная «{decodedBatch}» не найдена или доступ к ней ограничен
        </div>
      </div>
    );
  }

  const activePassports = waybill.passports.filter(
    (p) =>
      (p.status === "IN_STOCK" || p.status === "IN_PRODUCTION") &&
      Number(p.current_qty) > 0
  );

  const renderPassportRowActions = (p: PassportRead) => {
    const isActive =
      (p.status === "IN_STOCK" || p.status === "IN_PRODUCTION") &&
      Number(p.current_qty) > 0;

    return (
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {isActive && canProcess && (
          <button
            type="button"
            onClick={() =>
              navigate(`/terminal/process/${encodeURIComponent(p.passport_code)}`)
            }
            className="h-8 px-2.5 rounded-lg bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-200 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <ChefHat className="w-3.5 h-3.5" />
            <span>Переработка</span>
          </button>
        )}

        {isActive && canOutbound && (
          <button
            type="button"
            onClick={() =>
              navigate(
                `/warehouses/${p.current_store_id}/dispatch?passport=${encodeURIComponent(p.passport_code)}`,
                {
                  state: {
                    singlePassport: p,
                    waybillBatchNumber: waybill.batch_number,
                    storeName: p.current_store_name,
                  },
                }
              )
            }
            className="h-8 px-2.5 rounded-lg bg-[#8B1D1D]/10 hover:bg-[#8B1D1D]/15 text-[#8B1D1D] text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <Send className="w-3 h-3" />
            <span>Отправить</span>
          </button>
        )}

        {p.status === "IN_TRANSIT" && canInbound && (
          <button
            type="button"
            onClick={() =>
              navigate(`/terminal/receive?passportId=${encodeURIComponent(p.id)}`)
            }
            className="h-8 px-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Принять</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => navigate(`/passports/${encodeURIComponent(p.passport_code)}`)}
          className="h-8 px-2.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
          <span>Паспорт</span>
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-8">
      {/* Breadcrumbs & Back */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex items-center gap-1.5 text-xs text-slate-500 flex-wrap">
          <Link to="/warehouses" className="hover:text-[#8B1D1D] font-medium transition-colors">
            Склады
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          <span className="font-semibold text-slate-900">
            Накладная № {waybill.batch_number}
          </span>
        </nav>

        <button
          type="button"
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer shadow-2xs"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Назад</span>
        </button>
      </div>

      {/* Main Waybill Passport Card */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
        {/* Top Header */}
        <div className="p-4 sm:p-6 border-b border-slate-200 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3 sm:gap-4">
            <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-[#8B1D1D] text-white flex items-center justify-center shrink-0 shadow-xs">
              <FileText className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>

            <div>
              <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap">
                <h1 className="text-lg sm:text-xl md:text-2xl font-bold text-slate-900 font-mono">
                  Накладная {waybill.batch_number}
                </h1>
                <span
                  className={cn(
                    "px-2.5 py-0.5 rounded-full text-xs font-bold border",
                    waybill.active_passports > 0
                      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                      : waybill.in_transit_passports > 0
                        ? "bg-amber-50 text-amber-700 border-amber-200"
                        : "bg-slate-100 text-slate-600 border-slate-200"
                  )}
                >
                  {waybill.active_passports > 0
                    ? `Активна (${waybill.active_passports} парт.)`
                    : waybill.in_transit_passports > 0
                      ? `В пути (${waybill.in_transit_passports})`
                      : "Завершена"}
                </span>
              </div>

              <div className="text-xs sm:text-sm text-slate-600 mt-1 flex items-center gap-2 flex-wrap">
                <span>Всего партий: {waybill.total_passports}</span>
                {activeTotalStrings.length > 0 && (
                  <>
                    <span className="text-slate-300">•</span>
                    <span className="font-mono font-bold text-[#8B1D1D]">
                      {activeTotalStrings.join(" + ")}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {singleDispatchStoreId && canOutbound && (
              <button
                type="button"
                onClick={() =>
                  navigate(
                    `/warehouses/${singleDispatchStoreId}/dispatch?batch=${encodeURIComponent(waybill.batch_number)}`,
                    {
                      state: {
                        waybillBatchNumber: waybill.batch_number,
                        waybillPassports: activePassports,
                      },
                    }
                  )
                }
                className="h-10 px-4 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs sm:text-sm font-bold flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
              >
                <Send className="w-4 h-4 text-[#8B1D1D]" />
                <span>Отправить накладную</span>
              </button>
            )}

            <button
              type="button"
              disabled={printing}
              onClick={handlePrint}
              className="h-10 px-4 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white text-xs sm:text-sm font-bold flex items-center gap-2 shadow-2xs transition-colors cursor-pointer disabled:opacity-60"
            >
              <Printer className="w-4 h-4" />
              <span>{printing ? "Подготовка..." : "Печать паспорта"}</span>
            </button>
          </div>
        </div>

        {/* 2 Tabs */}
        <div className="px-4 sm:px-6 border-b border-slate-200 flex items-center gap-6 bg-white">
          <button
            type="button"
            onClick={() => setActiveTab("passport")}
            className={cn(
              "py-3.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors flex items-center gap-1.5 cursor-pointer",
              activeTab === "passport"
                ? "border-[#8B1D1D] text-[#8B1D1D]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            )}
          >
            <FileText className="h-4 w-4" />
            <span>Паспорт накладной</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("history")}
            className={cn(
              "py-3.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors flex items-center gap-1.5 cursor-pointer",
              activeTab === "history"
                ? "border-[#8B1D1D] text-[#8B1D1D]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            )}
          >
            <Route className="h-4 w-4" />
            <span>История операций</span>
            <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-slate-100 text-slate-600 font-bold">
              {waybill.events.length}
            </span>
          </button>
        </div>

        {/* Tab Body */}
        <div className="p-4 sm:p-6">
          {activeTab === "passport" ? (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Summary Specifications */}
                <div className="lg:col-span-2 space-y-2.5 text-xs">
                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">1. Номер накладной:</span>
                    <span className="font-bold text-slate-900 font-mono text-sm">
                      {waybill.batch_number}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">2. Активный остаток:</span>
                    <span className="font-bold font-mono text-sm text-[#8B1D1D] flex items-center gap-1.5">
                      <Scale className="w-3.5 h-3.5" />
                      {activeTotalStrings.length > 0 ? activeTotalStrings.join(" + ") : "0"}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">3. Склады хранения:</span>
                    <span className="font-semibold text-slate-900 flex items-center gap-1.5 text-right flex-wrap justify-end">
                      <Warehouse className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      {waybill.stores.length > 0
                        ? waybill.stores.map((s) => s.store_name).join(", ")
                        : "—"}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">4. Поставщик / Источник:</span>
                    <span className="font-semibold text-slate-900 flex items-center gap-1.5 text-right">
                      <Truck className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      {waybill.suppliers.length > 0 ? waybill.suppliers.join(", ") : "—"}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">5. Состояния партий:</span>
                    <span className="font-semibold text-slate-900">
                      {waybill.states.length > 0 ? waybill.states.join(", ") : "—"}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">6. Дата выработки:</span>
                    <span className="font-semibold text-slate-900 font-mono flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-slate-400" />
                      {waybill.production_dates.length > 0
                        ? waybill.production_dates.map(formatProductionDate).join(", ")
                        : "—"}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">7. Ответственный за хранение:</span>
                    <span className="font-semibold text-slate-900 flex items-center gap-1">
                      <UserCheck className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      {waybill.responsibles.length > 0
                        ? waybill.responsibles.join(", ")
                        : "—"}
                    </span>
                  </div>
                </div>

                {/* QR Code & Scan Card */}
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 flex flex-col items-center justify-center text-center space-y-3">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Штрихкод / QR накладной
                  </div>
                  <div className="p-3.5 bg-white border border-slate-200 rounded-2xl shadow-xs">
                    <QRCodeSVG value={waybill.qr_payload} size={156} level="M" />
                  </div>
                  <div className="font-mono font-bold text-xs px-3 py-1 bg-white border border-slate-200 rounded-lg text-slate-800">
                    {waybill.qr_payload}
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed max-w-[220px]">
                    Отсканируйте в терминале, чтобы сразу открыть накладную, переработку или отправку
                  </p>
                </div>
              </div>

              {/* Passports List Inside This Waybill */}
              <div className="space-y-3 pt-2 border-t border-slate-200">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs sm:text-sm font-bold uppercase tracking-wide text-slate-700 flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-[#8B1D1D]" />
                    <span>Состав накладной ({waybill.passports.length})</span>
                  </h2>
                </div>

                {/* Mobile Cards (< md) */}
                <div className="md:hidden space-y-2.5">
                  {waybill.passports.map((p) => {
                    const st = STATUS_BADGE[p.status] || {
                      label: p.status,
                      cls: "bg-slate-100 text-slate-700 border-slate-200",
                    };
                    return (
                      <div
                        key={p.id}
                        className="border border-slate-200 rounded-xl p-3.5 space-y-2.5 bg-slate-50/40"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-bold text-sm text-[#8B1D1D]">
                                Партия № {p.passport_code}
                              </span>
                              <span
                                className={cn(
                                  "px-2 py-0.5 rounded-full text-[10px] font-bold border",
                                  st.cls
                                )}
                              >
                                {st.label}
                              </span>
                            </div>
                            <div className="font-semibold text-sm text-slate-900 mt-0.5">
                              {p.product_name}
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                              <MapPin className="w-3 h-3 shrink-0" />
                              {p.current_store_name}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-mono font-bold text-sm text-slate-900">
                              {formatQty(p.current_qty, p.unit_name)}
                            </div>
                            <div className="text-[11px] text-slate-500">{p.current_state}</div>
                          </div>
                        </div>

                        <div className="pt-2 border-t border-slate-200/70">
                          {renderPassportRowActions(p)}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Table (>= md) */}
                <div className="hidden md:block border border-slate-200 rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                      <tr>
                        <th className="px-4 py-3">Партия №</th>
                        <th className="px-4 py-3">Товар</th>
                        <th className="px-4 py-3">Склад</th>
                        <th className="px-4 py-3">Статус</th>
                        <th className="px-4 py-3 text-right">Остаток</th>
                        <th className="px-4 py-3 text-right">Операции</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {waybill.passports.map((p) => {
                        const st = STATUS_BADGE[p.status] || {
                          label: p.status,
                          cls: "bg-slate-100 text-slate-700 border-slate-200",
                        };
                        return (
                          <tr key={p.id} className="hover:bg-slate-50/70 transition-colors">
                            <td className="px-4 py-3 font-mono font-bold text-[#8B1D1D] whitespace-nowrap">
                              <Link
                                to={`/passports/${encodeURIComponent(p.passport_code)}`}
                                className="hover:underline"
                              >
                                № {p.passport_code}
                              </Link>
                            </td>
                            <td className="px-4 py-3">
                              <div className="font-semibold text-slate-900">{p.product_name}</div>
                              <div className="text-[11px] text-slate-500">{p.current_state}</div>
                            </td>
                            <td className="px-4 py-3 text-slate-700">{p.current_store_name}</td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span
                                className={cn(
                                  "px-2 py-0.5 rounded-full text-[11px] font-semibold border",
                                  st.cls
                                )}
                              >
                                {st.label}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                              {formatQty(p.current_qty, p.unit_name)}
                            </td>
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              {renderPassportRowActions(p)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : waybill.events.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              По этой накладной пока нет зарегистрированных операций
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-3">
                {waybill.events
                  .slice(
                    (Math.min(
                      eventsPage,
                      Math.max(1, Math.ceil(waybill.events.length / eventsPageSize))
                    ) -
                      1) *
                      eventsPageSize,
                    Math.min(
                      eventsPage,
                      Math.max(1, Math.ceil(waybill.events.length / eventsPageSize))
                    ) * eventsPageSize
                  )
                  .map((ev) => {
                    const meta = EVENT_TYPE_MAP[ev.event_type] || {
                      label: ev.event_type,
                      cls: "bg-slate-100 text-slate-700 border-slate-200",
                    };
                    return (
                      <div
                        key={ev.id}
                        className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/40 space-y-1.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className={cn(
                                "px-2 py-0.5 rounded text-[11px] font-semibold border",
                                meta.cls
                              )}
                            >
                              {meta.label}
                            </span>
                            <span className="font-semibold text-slate-900">
                              {ev.product_name_snapshot}
                            </span>
                          </div>
                          <span className="font-mono text-[11px] text-slate-400">
                            {formatDushanbeDateTime(ev.registered_at)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-slate-600">
                          <span>
                            {ev.from_location_name} →{" "}
                            <strong className="text-slate-900">{ev.to_location_name}</strong>
                          </span>
                          <span className="font-mono font-bold text-slate-900">
                            {formatQty(ev.qty_snapshot)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span>Оператор: {ev.operator_name_snapshot}</span>
                          <span>Отв.: {ev.storage_responsible_snapshot}</span>
                        </div>

                        {ev.notes && (
                          <div className="text-xs text-slate-600 bg-white p-2 rounded-lg border border-slate-200/70">
                            Примечание: {ev.notes}
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>

              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                <PaginationControls
                  currentPage={Math.min(
                    eventsPage,
                    Math.max(1, Math.ceil(waybill.events.length / eventsPageSize))
                  )}
                  totalItems={waybill.events.length}
                  pageSize={eventsPageSize}
                  onPageChange={setEventsPage}
                  itemName="событий"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
