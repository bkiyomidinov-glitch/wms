import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChefHat,
  ChevronRight,
  FileText,
  Layers,
  MapPin,
  Printer,
  Route,
  Scale,
  ShieldCheck,
  Split,
  Truck,
  UserCheck,
  Warehouse,
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { apiRequest } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { printPassportLabel } from "@/lib/printPassportLabel";
import {
  cn,
  formatDushanbeDateTime,
  formatProductionDate,
  formatQty,
} from "@/lib/utils";
import type {
  PassportGenealogyNode,
  PassportGenealogyTree,
  PassportRead,
} from "@/types/api";

const EVENT_TYPE_LABELS: Record<string, { label: string; color: string }> = {
  INITIAL_RECEIPT: { label: "Приемка товара", color: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  DISPATCH: { label: "Отправка на склад", color: "bg-blue-50 text-blue-700 border-blue-200" },
  ACCEPT_RECEIPT: { label: "Приемка на складе", color: "bg-teal-50 text-teal-700 border-teal-200" },
  SPLIT_OUT: { label: "Отделение веса", color: "bg-amber-50 text-amber-700 border-amber-200" },
  PROCESSING_CONSUME: { label: "Списание в переработку", color: "bg-purple-50 text-purple-700 border-purple-200" },
  PROCESSING_PRODUCE: { label: "Выпуск продукции", color: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  SHIPMENT: { label: "Отгрузка покупателю", color: "bg-slate-100 text-slate-700 border-slate-300" },
};

const NODE_STATUS_SHORT: Record<string, { label: string; cls: string }> = {
  IN_STOCK: { label: "На складе", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  IN_TRANSIT: { label: "В пути", cls: "bg-amber-50 text-amber-700 border-amber-200" },
  IN_PRODUCTION: { label: "В производстве", cls: "bg-blue-50 text-blue-700 border-blue-200" },
  PROCESSED: { label: "Переработан", cls: "bg-purple-50 text-purple-700 border-purple-200" },
  DEPLETED: { label: "Исчерпан", cls: "bg-slate-100 text-slate-500 border-slate-200" },
  SHIPPED: { label: "Отгружен", cls: "bg-slate-100 text-slate-700 border-slate-300" },
};

function GenealogyNodeItem({
  node,
  currentId,
  depth = 0,
}: {
  node: PassportGenealogyNode;
  currentId: string;
  depth?: number;
}) {
  const isCurrent = node.id === currentId;
  const st = NODE_STATUS_SHORT[node.status] || {
    label: node.status,
    cls: "bg-slate-100 text-slate-700 border-slate-200",
  };

  return (
    <div className={cn("space-y-1.5", depth > 0 && "ml-4 sm:ml-6 pl-3 border-l-2 border-slate-200")}>
      <Link
        to={`/passports/${encodeURIComponent(node.passport_code)}`}
        className={cn(
          "block p-3 rounded-xl border transition-colors",
          isCurrent
            ? "border-[#8B1D1D] bg-[#8B1D1D]/5 ring-1 ring-[#8B1D1D]/20"
            : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70"
        )}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <span
              className={cn(
                "px-2 py-0.5 rounded font-mono text-xs font-bold",
                isCurrent ? "bg-[#8B1D1D] text-white" : "bg-slate-900 text-white"
              )}
            >
              № {node.passport_code}
            </span>
            <span className="text-xs font-bold text-slate-900 truncate">
              {node.product_name}
            </span>
            <span className={cn("px-2 py-0.5 rounded-full text-[10px] font-semibold border", st.cls)}>
              {st.label}
            </span>
            {isCurrent && (
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#8B1D1D]">
                Текущая партия
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs shrink-0">
            <span className="font-mono font-bold text-slate-900">
              {formatQty(node.current_qty, node.unit_name)}
              {Number(node.initial_qty) > 0 && Number(node.initial_qty) !== Number(node.current_qty) && (
                <span className="text-slate-400 font-normal">
                  {" "}
                  (из {formatQty(node.initial_qty, node.unit_name)})
                </span>
              )}
            </span>
            <span className="text-slate-500">{node.current_store_name}</span>
          </div>
        </div>
      </Link>

      {node.children.length > 0 && (
        <div className="space-y-1.5">
          {node.children.map((ch) => (
            <GenealogyNodeItem key={ch.id} node={ch} currentId={currentId} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

export function PassportDetailPage() {
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const decodedCode = code ? decodeURIComponent(code) : "";
  const [activeTab, setActiveTab] = useState<"passport" | "journey">("passport");
  const [printing, setPrinting] = useState(false);
  const [eventsPage, setEventsPage] = useState(1);
  const eventsPageSize = 15;

  useEffect(() => {
    setEventsPage(1);
  }, [decodedCode]);

  const {
    data: passport,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["passport", decodedCode],
    queryFn: () =>
      apiRequest<PassportRead>(`/api/v1/passports/${encodeURIComponent(decodedCode)}`),
    enabled: Boolean(decodedCode),
  });

  const { data: genealogy } = useQuery({
    queryKey: ["passport-genealogy", decodedCode],
    queryFn: () =>
      apiRequest<PassportGenealogyTree>(
        `/api/v1/passports/${encodeURIComponent(decodedCode)}/genealogy`
      ),
    enabled: Boolean(decodedCode),
  });

  const canProcessThis = useMemo(() => {
    if (!user || !passport) return false;
    const isAdmin = user.role === "SUPER_ADMIN" || user.role === "DIRECTOR";
    const hasPerm = isAdmin || Boolean(user.permissions?.can_process);
    if (!hasPerm) return false;
    const hasStore =
      isAdmin ||
      !user.store_ids?.length ||
      user.store_ids.includes(passport.current_store_id);
    if (!hasStore) return false;
    return (
      (passport.status === "IN_STOCK" || passport.status === "IN_PRODUCTION") &&
      Number(passport.current_qty) > 0
    );
  }, [user, passport]);

  const handlePrint = async () => {
    if (!passport || printing) return;
    setPrinting(true);
    try {
      await printPassportLabel(passport);
    } finally {
      setPrinting(false);
    }
  };

  const handleGoBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else if (passport) {
      navigate(`/warehouses/${passport.current_store_id}/products/${passport.product_id}`);
    } else {
      navigate("/warehouses");
    }
  };

  const renderStatusBadge = (status: string) => {
    switch (status) {
      case "IN_STOCK":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <CheckCircle2 className="h-3 w-3" /> На складе
          </span>
        );
      case "IN_TRANSIT":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
            <Truck className="h-3 w-3" /> В пути
          </span>
        );
      case "IN_PRODUCTION":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
            <ChefHat className="h-3 w-3" /> В производстве
          </span>
        );
      case "DEPLETED":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-500 border border-slate-200">
            <Split className="h-3 w-3" /> Исчерпан
          </span>
        );
      case "PROCESSED":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-purple-50 text-purple-700 border border-purple-200">
            Переработан
          </span>
        );
      case "SHIPPED":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-300">
            Отгружен
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs bg-slate-100 text-slate-700">
            {status}
          </span>
        );
    }
  };

  if (isLoading) {
    return (
      <div className="p-16 text-center text-slate-400 text-sm">
        Загрузка паспорта партии...
      </div>
    );
  }

  if (isError || !passport) {
    return (
      <div className="max-w-3xl mx-auto space-y-4">
        <button
          type="button"
          onClick={handleGoBack}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Назад</span>
        </button>
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-rose-600">
          Паспорт партии № {decodedCode} не найден
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Breadcrumbs & Back Button */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex items-center gap-1.5 text-xs text-slate-500 flex-wrap">
          <Link to="/warehouses" className="hover:text-[#8B1D1D] font-medium transition-colors">
            Склады
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          <Link
            to={`/warehouses/${passport.current_store_id}`}
            className="hover:text-[#8B1D1D] font-medium transition-colors"
          >
            {passport.current_store_name}
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          <Link
            to={`/warehouses/${passport.current_store_id}/products/${passport.product_id}`}
            className="hover:text-[#8B1D1D] font-medium transition-colors"
          >
            {passport.product_name}
          </Link>
          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          <span className="font-semibold text-slate-900 font-mono">
            Партия № {passport.passport_code}
          </span>
        </nav>

        <button
          type="button"
          onClick={handleGoBack}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer shadow-2xs"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Назад</span>
        </button>
      </div>

      {/* Main Header Card */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
        <div className="p-4 sm:px-6 sm:py-4 border-b border-slate-200/90 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-slate-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#8B1D1D] text-white flex items-center justify-center shadow-xs shrink-0">
              <FileText className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg md:text-xl font-bold text-slate-900 font-mono">
                  Партия № {passport.passport_code}
                </h1>
                {renderStatusBadge(passport.status)}
              </div>
              <p className="text-xs text-slate-500 mt-0.5 break-words">
                {passport.product_name} • {formatQty(passport.current_qty, passport.unit_name)} •{" "}
                {passport.current_store_name}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:flex sm:items-center gap-2 w-full sm:w-auto shrink-0">
            {canProcessThis && (
              <button
                type="button"
                onClick={() =>
                  navigate(`/terminal/process/${encodeURIComponent(passport.passport_code)}`)
                }
                className="h-11 sm:h-9 px-4 rounded-xl sm:rounded-lg bg-slate-900 hover:bg-black text-white text-xs sm:text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer shadow-xs"
              >
                <Layers className="h-4 w-4 text-amber-400" />
                <span>Переработать</span>
              </button>
            )}

            <button
              type="button"
              onClick={handlePrint}
              disabled={printing}
              className="h-11 sm:h-9 px-4 rounded-xl sm:rounded-lg bg-[#8B1D1D] hover:bg-[#721717] text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer shadow-xs"
            >
              <Printer className="h-4 w-4" />
              <span>{printing ? "Подготовка печати..." : "Печать паспорта"}</span>
            </button>
          </div>
        </div>

        {/* 2 Tabs: Паспорт (10 пунктов) и Путь партии */}
        <div className="flex items-center border-b border-slate-200 bg-slate-50 px-3 sm:px-6 gap-1 sm:gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab("passport")}
            className={cn(
              "py-3 px-2.5 sm:px-4 text-xs font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0",
              activeTab === "passport"
                ? "border-[#8B1D1D] text-[#8B1D1D]"
                : "border-transparent text-slate-500 hover:text-slate-900"
            )}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>Паспорт (10 пунктов)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("journey")}
            className={cn(
              "py-3 px-2.5 sm:px-4 text-xs font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0",
              activeTab === "journey"
                ? "border-[#8B1D1D] text-[#8B1D1D]"
                : "border-transparent text-slate-500 hover:text-slate-900"
            )}
          >
            <Route className="h-3.5 w-3.5" />
            <span>Путь партии</span>
            <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[#8B1D1D] text-white font-mono">
              {passport.events.length}
            </span>
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6">
          {activeTab === "passport" ? (
            <div className="space-y-5 sm:space-y-6">
              {/* Summary Hero + QR */}
              <div className="border border-slate-200 rounded-2xl p-4 sm:p-5 bg-gradient-to-br from-slate-50/50 to-white flex flex-col md:flex-row items-center justify-between gap-5 shadow-2xs">
                <div className="space-y-2 flex-1 w-full min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2.5 py-0.5 rounded text-xs font-mono font-bold bg-[#8B1D1D] text-white">
                      Партия № {passport.passport_code}
                    </span>
                    <span className="text-xs text-slate-500 font-mono">
                      ШК: {passport.product_barcode}
                    </span>
                    {passport.parent_passport_code && (
                      <Link
                        to={`/passports/${encodeURIComponent(passport.parent_passport_code)}`}
                        className="text-xs text-[#8B1D1D] font-mono hover:underline"
                      >
                        Родитель: № {passport.parent_passport_code}
                      </Link>
                    )}
                  </div>
                  <h2 className="text-2xl font-black text-slate-900 tracking-tight">
                    {passport.product_name}
                  </h2>
                  <div className="flex items-center gap-4 text-xs text-slate-600 flex-wrap">
                    <div className="flex items-center gap-1">
                      <Warehouse className="h-3.5 w-3.5 text-[#8B1D1D]" />
                      <span>
                        Склад: <strong>{passport.current_store_name}</strong>
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Scale className="h-3.5 w-3.5 text-blue-600" />
                      <span>
                        Остаток:{" "}
                        <strong className="text-base text-[#8B1D1D] font-mono">
                          {formatQty(passport.current_qty, passport.unit_name)}
                        </strong>
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                      <span>
                        Состояние: <strong>{passport.current_state}</strong>
                      </span>
                    </div>
                  </div>
                </div>

                {/* QR Code */}
                <div className="p-3 bg-white border border-slate-200 rounded-xl flex flex-col items-center gap-1.5 shadow-2xs shrink-0">
                  <QRCodeSVG value={passport.qr_payload} size={110} level="M" />
                  <span className="text-[10px] font-mono font-bold text-slate-700 tracking-wider">
                    {passport.qr_payload}
                  </span>
                </div>
              </div>

              {/* 10 Points Specification */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Спецификация партии (10 обязательных параметров)
                </h3>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">1. Состояние продукции:</span>
                    <span className="font-semibold px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                      {passport.current_state}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">2. Вид продукции:</span>
                    <span className="font-semibold text-slate-900">
                      {passport.current_product_type}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">3. Товар и штрихкод:</span>
                    <span className="font-semibold text-slate-900 font-mono text-right break-all">
                      {passport.product_name} ({passport.product_barcode})
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">4. Фактический остаток / Исходный:</span>
                    <span className="font-bold font-mono text-sm text-[#8B1D1D]">
                      {formatQty(passport.current_qty, passport.unit_name)} /{" "}
                      {formatQty(passport.initial_qty, passport.unit_name)}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">5. Номер партии:</span>
                    <Link
                      to={`/waybills/${encodeURIComponent(passport.batch_number)}`}
                      className="font-semibold text-[#8B1D1D] hover:underline font-mono"
                      title="Открыть паспорт накладной"
                    >
                      {passport.batch_number}
                    </Link>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">6. Дата изготовления:</span>
                    <span className="font-semibold text-slate-900 font-mono">
                      {formatProductionDate(passport.production_date)}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">7. Ответственный за хранение:</span>
                    <span className="font-semibold text-slate-900 flex items-center gap-1">
                      <UserCheck className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      {passport.current_storage_responsible}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">8. Создан оператором (UTC+5):</span>
                    <span className="font-medium text-slate-700 text-right">
                      {passport.created_by_operator_name || "Оператор"} •{" "}
                      <span className="font-mono text-[11px] text-slate-400">
                        {formatDushanbeDateTime(passport.created_at)}
                      </span>
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">9. Текущий склад:</span>
                    <span className="font-semibold text-slate-900 flex items-center gap-1">
                      <MapPin className="h-3.5 w-3.5 text-[#8B1D1D] shrink-0" />
                      {passport.current_store_name}
                    </span>
                  </div>

                  <div className="p-3 bg-slate-50/70 border border-slate-200/80 rounded-xl flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-500">10. Статус партии:</span>
                    <span>{renderStatusBadge(passport.status)}</span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {genealogy?.tree_root && (
                <div className="space-y-2.5">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Цепочка происхождения и разделения партий
                  </div>
                  <GenealogyNodeItem node={genealogy.tree_root} currentId={passport.id} />
                </div>
              )}

              {genealogy?.acts && genealogy.acts.length > 0 && (
                <div className="space-y-2.5">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Акты переработки в цепочке ({genealogy.acts.length})
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {genealogy.acts.map((act) => (
                      <div
                        key={act.id}
                        className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 pb-2">
                          <span className="font-mono font-bold text-[#8B1D1D]">
                            {act.act_code}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400">
                            {formatDushanbeDateTime(act.performed_at)}
                          </span>
                        </div>
                        <div className="text-slate-700">
                          Сырье:{" "}
                          {act.source_passport_code ? (
                            <Link
                              to={`/passports/${encodeURIComponent(act.source_passport_code)}`}
                              className="font-mono font-bold text-[#8B1D1D] hover:underline"
                            >
                              № {act.source_passport_code}
                            </Link>
                          ) : (
                            "—"
                          )}
                          {act.source_product_name ? ` (${act.source_product_name})` : ""}
                        </div>
                        <div className="text-slate-600 flex items-center gap-1.5 flex-wrap">
                          <span>{act.store_name || "Склад"}</span>
                          <ArrowRight className="w-3 h-3 text-slate-400" />
                          <span>{act.target_store_name || "Склад"}</span>
                          {act.performed_by_name && (
                            <span className="text-slate-400">• {act.performed_by_name}</span>
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-2 pt-1 font-mono">
                          <div className="p-2 rounded-lg bg-white border border-slate-200">
                            <div className="text-[10px] text-slate-400">Взято</div>
                            <div className="font-bold text-slate-900">{formatQty(act.input_qty)}</div>
                          </div>
                          <div className="p-2 rounded-lg bg-white border border-slate-200">
                            <div className="text-[10px] text-slate-400">Выход</div>
                            <div className="font-bold text-emerald-700">{formatQty(act.output_qty)}</div>
                          </div>
                          <div className="p-2 rounded-lg bg-white border border-slate-200">
                            <div className="text-[10px] text-slate-400">Потери</div>
                            <div className="font-bold text-amber-700">
                              {formatQty(act.loss_qty)} ({act.loss_percent}%)
                            </div>
                          </div>
                        </div>
                        {act.loss_reason && (
                          <div className="text-[11px] text-slate-600">
                            Причина потери: <span className="font-medium">{act.loss_reason}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="text-xs text-slate-500 flex items-center justify-between">
                <span className="font-bold uppercase tracking-wider text-slate-400">
                  История движения и переработки партии
                </span>
                <span>
                  Событий: <strong>{passport.events.length}</strong>
                </span>
              </div>

              <div className="space-y-3 relative before:absolute before:left-4 before:top-4 before:bottom-4 before:w-0.5 before:bg-slate-200">
                {passport.events
                  .slice(
                    (Math.min(
                      eventsPage,
                      Math.max(1, Math.ceil(passport.events.length / eventsPageSize)),
                    ) -
                      1) *
                      eventsPageSize,
                    Math.min(
                      eventsPage,
                      Math.max(1, Math.ceil(passport.events.length / eventsPageSize)),
                    ) * eventsPageSize,
                  )
                  .map((ev) => {
                  const cfg = EVENT_TYPE_LABELS[ev.event_type] || {
                    label: ev.event_type,
                    color: "bg-slate-100 text-slate-700 border-slate-200",
                  };

                  return (
                    <div
                      key={ev.id}
                      className="relative pl-10 border border-slate-200 rounded-xl p-4 bg-white shadow-2xs space-y-2.5"
                    >
                      <div className="absolute left-2.5 top-5 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-2 border-[#8B1D1D] flex items-center justify-center">
                        <div className="w-1.5 h-1.5 rounded-full bg-[#8B1D1D]" />
                      </div>

                      <div className="flex items-center justify-between text-xs border-b border-slate-100 pb-2 flex-wrap gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={cn(
                              "font-bold px-2 py-0.5 rounded text-[11px] border",
                              cfg.color
                            )}
                          >
                            {cfg.label}
                          </span>
                          {ev.state_changed_from && (
                            <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                              Смена состояния: {ev.state_changed_from} → {ev.state_snapshot}
                            </span>
                          )}
                          {ev.fifo_bypassed && (
                            <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-300">
                              Очередность: Отправлена в обход более ранней партии №{" "}
                              {ev.recommended_passport_code || "..."}
                            </span>
                          )}
                        </div>

                        <span className="text-[11px] font-mono text-slate-400">
                          {formatDushanbeDateTime(ev.registered_at)}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
                        <div>
                          <span className="text-slate-400 text-[10px] uppercase">Количество:</span>
                          <div className="font-mono font-bold text-slate-900 mt-0.5">
                            {formatQty(ev.qty_snapshot, passport.unit_name)}
                            {Number(ev.qty_delta) !== 0 && (
                              <span
                                className={cn(
                                  "ml-1 text-[11px]",
                                  Number(ev.qty_delta) > 0 ? "text-emerald-600" : "text-rose-600"
                                )}
                              >
                                ({Number(ev.qty_delta) > 0 ? "+" : ""}
                                {formatQty(ev.qty_delta, passport.unit_name)})
                              </span>
                            )}
                          </div>
                        </div>

                        <div>
                          <span className="text-slate-400 text-[10px] uppercase">Состояние:</span>
                          <div className="font-semibold text-slate-800 mt-0.5 truncate">
                            {ev.state_snapshot} • {ev.product_type_snapshot}
                          </div>
                        </div>

                        <div>
                          <span className="text-slate-400 text-[10px] uppercase">Маршрут:</span>
                          <div className="text-slate-700 mt-0.5 truncate flex items-center gap-1">
                            <span className="font-medium">{ev.from_location_name}</span>
                            <ArrowRight className="h-3 w-3 text-slate-400 shrink-0" />
                            <span className="font-medium text-slate-900">{ev.to_location_name}</span>
                          </div>
                        </div>

                        <div>
                          <span className="text-slate-400 text-[10px] uppercase">Ответственные:</span>
                          <div className="text-slate-700 mt-0.5 truncate">
                            {ev.storage_responsible_snapshot} ({ev.operator_name_snapshot})
                          </div>
                        </div>
                      </div>

                      {ev.notes && (
                        <div className="text-xs text-slate-600 bg-slate-50 p-2 rounded-lg border border-slate-100">
                          Примечание: {ev.notes}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {passport.events.length > 0 && (
                <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                  <PaginationControls
                    currentPage={Math.min(
                      eventsPage,
                      Math.max(1, Math.ceil(passport.events.length / eventsPageSize)),
                    )}
                    totalItems={passport.events.length}
                    pageSize={eventsPageSize}
                    onPageChange={setEventsPage}
                    itemName="событий"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
