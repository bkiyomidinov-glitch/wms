import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Eye,
  MapPin,
  Package,
  Plus,
  Printer,
  RotateCw,
  Scale,
  ShieldCheck,
  User,
} from "lucide-react";
import { ProductConfiguredAttributesFields } from "@/components/dynamic/ProductConfiguredAttributesFields";
import { apiRequest, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { printPassportLabel } from "@/lib/printPassportLabel";
import {
  blockNonIntegerKeys,
  cn,
  formatDecimalInput,
  formatProductionDate,
  formatQty,
} from "@/lib/utils";
import type { PassportRead, Product, Store } from "@/types/api";

const STATE_OPTIONS = [
  "Охлажденное",
  "Заморозка",
  "Свежее",
  "Копченое",
  "Сухое",
];

export function ReceivePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialProductId = searchParams.get("productId") || "";
  const initialStoreId = searchParams.get("storeId") || "";
  const initialPassportId = searchParams.get("passportId") || "";

  const [mode, setMode] = useState<"accept" | "direct">(
    initialPassportId ? "accept" : "direct"
  );
  const [storeId, setStoreId] = useState<string>(initialStoreId);
  const [productId, setProductId] = useState<string>(initialProductId);

  // Accept incoming mode states
  const [selectedPendingId, setSelectedPendingId] = useState<string>(initialPassportId);
  const [actualQty, setActualQty] = useState<string>("");

  // Direct receipt mode states
  const [qty, setQty] = useState<string>("");
  const [state, setState] = useState<string>("Охлажденное");
  const [batchNumber, setBatchNumber] = useState<string>(
    `П-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`
  );
  const [productionDate, setProductionDate] = useState<string>(
    new Date().toISOString().slice(0, 10)
  );
  const [fromLocation, setFromLocation] = useState<string>("Поставщик");
  const [storageResponsible, setStorageResponsible] = useState<string>(
    user?.full_name || ""
  );
  const [customAttrValues, setCustomAttrValues] = useState<Record<string, unknown>>({});
  const [notes, setNotes] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);

  const [successResult, setSuccessResult] = useState<{
    passport: PassportRead;
    mode: "accept" | "direct";
  } | null>(null);

  const { data: stores = [] } = useQuery({
    queryKey: ["stores"],
    queryFn: () => apiRequest<Store[]>("/api/v1/stores"),
  });

  const { data: products = [] } = useQuery({
    queryKey: ["products"],
    queryFn: () => apiRequest<Product[]>("/api/v1/products?limit=250"),
  });

  const { data: inTransitList = [] } = useQuery<PassportRead[]>({
    queryKey: ["passports", "in-transit"],
    queryFn: () => apiRequest<PassportRead[]>("/api/v1/passports/in-transit"),
  });

  const { data: explicitPassport } = useQuery<PassportRead | null>({
    queryKey: ["passports", "detail-param", initialPassportId],
    queryFn: () =>
      initialPassportId
        ? apiRequest<PassportRead>(`/api/v1/passports/${encodeURIComponent(initialPassportId)}`)
        : Promise.resolve(null),
    enabled: Boolean(initialPassportId),
  });

  // Ensure explicit passport is applied when loaded
  useEffect(() => {
    if (!explicitPassport) return;
    if (explicitPassport.status === "IN_TRANSIT") {
      setMode("accept");
      setSelectedPendingId(explicitPassport.id);
      if (explicitPassport.pending_target_store_id) {
        setStoreId(explicitPassport.pending_target_store_id);
      }
      setProductId(explicitPassport.product_id);
      setActualQty(formatDecimalInput(explicitPassport.current_qty));
      setState(explicitPassport.current_state || "Охлажденное");
    }
  }, [explicitPassport]);

  // Initial defaults for stores & products
  useEffect(() => {
    if (!storageResponsible && user?.full_name) {
      setStorageResponsible(user.full_name);
    }
    if (!storeId && stores.length > 0 && !initialPassportId) {
      const defStore =
        (initialStoreId && stores.find((s) => s.id === initialStoreId)) ||
        (user?.store_id && stores.find((s) => s.id === user.store_id)) ||
        stores[0];
      if (defStore) setStoreId(defStore.id);
    }
    if (!productId && products.length > 0 && !initialPassportId) {
      const defProd =
        (initialProductId && products.find((p) => p.id === initialProductId)) ||
        products[0];
      if (defProd) setProductId(defProd.id);
    }
  }, [
    stores,
    products,
    user,
    initialStoreId,
    initialProductId,
    initialPassportId,
    storeId,
    productId,
    storageResponsible,
  ]);

  // Combined incoming list (ensuring explicitPassport is available immediately)
  const effectiveInTransit = useMemo(() => {
    if (
      explicitPassport &&
      explicitPassport.status === "IN_TRANSIT" &&
      !inTransitList.some((p) => p.id === explicitPassport.id)
    ) {
      return [explicitPassport, ...inTransitList];
    }
    return inTransitList;
  }, [inTransitList, explicitPassport]);

  // Pending items matching current (storeId, productId)
  const matchingPending = useMemo(() => {
    return effectiveInTransit.filter(
      (p) =>
        (!storeId || p.pending_target_store_id === storeId) &&
        (!productId || p.product_id === productId)
    );
  }, [effectiveInTransit, storeId, productId]);

  useEffect(() => {
    if (initialPassportId) return;
    if (matchingPending.length > 0) {
      setMode("accept");
      const currentMatch =
        matchingPending.find((p) => p.id === selectedPendingId) || matchingPending[0];
      setSelectedPendingId(currentMatch.id);
      setActualQty(formatDecimalInput(currentMatch.current_qty));
      setState(currentMatch.current_state || "Охлажденное");
    } else {
      setMode("direct");
      setSelectedPendingId("");
    }
  }, [storeId, productId, matchingPending.length, matchingPending[0]?.id, initialPassportId]);

  const selectedPending =
    matchingPending.find((p) => p.id === selectedPendingId) ||
    (explicitPassport && explicitPassport.status === "IN_TRANSIT" ? explicitPassport : null) ||
    matchingPending[0] ||
    null;
  const selectedProduct = products.find((p) => p.id === productId) || null;
  const selectedStore = stores.find((s) => s.id === storeId) || null;

  const isPiece =
    selectedProduct?.base_unit?.code === "pcs" ||
    (mode === "accept" && selectedPending?.unit_name?.toLowerCase() === "шт");
  const unitName = selectedProduct?.base_unit?.name || selectedPending?.unit_name || "кг";

  const expectedQty = Number(selectedPending?.current_qty || 0);
  const numActualQty = Number(actualQty.replace(",", ".") || 0);
  const numDirectQty = Number(qty.replace(",", ".") || 0);
  const deltaQty = mode === "accept" && selectedPending ? numActualQty - expectedQty : 0;

  const directMutation = useMutation({
    mutationFn: async () => {
      if (!storeId) throw new Error("Выберите склад приемки");
      if (!productId) throw new Error("Выберите товар");
      if (numDirectQty <= 0) throw new Error("Укажите количество больше 0");
      if (isPiece && !Number.isInteger(numDirectQty)) {
        throw new Error("Для штучного товара введите целое число");
      }
      if (!batchNumber.trim()) throw new Error("Укажите номер партии");
      if (!productionDate) throw new Error("Укажите дату выработки");
      if (!storageResponsible.trim()) throw new Error("Укажите ответственного за хранение");

      if (selectedProduct?.configured_attributes) {
        const reqAttrs = selectedProduct.configured_attributes.filter(
          (a) => (a.applies_to === "INBOUND" || a.applies_to === "BOTH") && a.is_required
        );
        for (const attr of reqAttrs) {
          const val = customAttrValues[attr.key];
          if (val === undefined || val === null || String(val).trim() === "") {
            throw new Error(`Заполните обязательное поле «${attr.label}»`);
          }
        }
      }

      const defaultProductType =
        selectedStore?.store_type === "FGS_WAREHOUSE" ? "Г.П." : "Сырье пром.";

      return apiRequest<PassportRead>("/api/v1/passports/initial-receipt", {
        method: "POST",
        body: JSON.stringify({
          store_id: storeId,
          product_id: productId,
          qty: numDirectQty,
          batch_number: batchNumber.trim(),
          production_date: productionDate,
          initial_state: state,
          initial_product_type: defaultProductType,
          storage_responsible: storageResponsible.trim(),
          from_location_name: fromLocation.trim() || "Поставщик",
          custom_attributes: customAttrValues,
          notes: notes.trim() || undefined,
        }),
      });
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setSuccessResult({ passport: data, mode: "direct" });
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error ? err.message : "Ошибка приемки"
      );
    },
  });

  const acceptMutation = useMutation({
    mutationFn: async () => {
      if (!selectedPending) throw new Error("Не выбрана входящая отправка");
      if (numActualQty <= 0) throw new Error("Укажите фактическое количество больше 0");
      if (isPiece && !Number.isInteger(numActualQty)) {
        throw new Error("Для штучного товара введите целое число");
      }
      if (!storageResponsible.trim()) throw new Error("Укажите ответственного за хранение");

      return apiRequest<PassportRead>(
        `/api/v1/passports/${selectedPending.id}/accept-receipt`,
        {
          method: "POST",
          body: JSON.stringify({
            actual_qty_at_receipt: numActualQty,
            state_at_receipt: state,
            storage_responsible: storageResponsible.trim(),
            notes: notes.trim() || undefined,
            custom_attributes: customAttrValues,
          }),
        }
      );
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setSuccessResult({ passport: data, mode: "accept" });
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Ошибка подтверждения приемки"
      );
    },
  });

  const isBusy = directMutation.isPending || acceptMutation.isPending;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (mode === "accept") {
      acceptMutation.mutate();
    } else {
      directMutation.mutate();
    }
  };

  const handlePrint = async (p: PassportRead) => {
    if (printing) return;
    setPrinting(true);
    try {
      await printPassportLabel(p);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Ошибка печати этикетки");
    } finally {
      setPrinting(false);
    }
  };

  const handleReceiveMore = () => {
    setSuccessResult(null);
    setQty("");
    setActualQty("");
    setNotes("");
    setErrorMessage(null);
    if (initialPassportId) {
      setSelectedPendingId("");
      setMode("direct");
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("passportId");
          return next;
        },
        { replace: true }
      );
    }
  };

  // =========================================================================
  // SUCCESS SCREEN (Mandatory Batch Number & Lineage Confirmation)
  // =========================================================================
  if (successResult) {
    const p = successResult.passport;
    return (
      <div className="max-w-lg mx-auto py-4 sm:py-6 space-y-5">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs text-center space-y-5">
          <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-9 h-9" />
          </div>

          <div className="space-y-1">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
              Товар успешно принят
            </h1>
            <p className="text-sm text-slate-500">
              {successResult.mode === "accept"
                ? "Входящая партия принята на баланс склада"
                : "Первичный приход оформлен и создан паспорт партии"}
            </p>
          </div>

          {/* Lineage / Batch Code Highlight */}
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-1.5">
            {p.parent_passport_code ? (
              <div className="flex flex-wrap items-center justify-center gap-2 text-sm sm:text-base font-bold text-slate-900">
                <span className="text-slate-600">
                  Было: Партия № {p.parent_passport_code}
                </span>
                <ArrowRight className="w-4 h-4 text-emerald-700 shrink-0" />
                <span className="text-emerald-800">
                  Новая: Партия № {p.passport_code}
                </span>
              </div>
            ) : (
              <div className="text-base sm:text-lg font-extrabold text-emerald-900">
                Присвоен номер: Партия № {p.passport_code}
              </div>
            )}
            <div className="text-xs font-mono text-emerald-700">
              QR: {p.qr_payload}
            </div>
          </div>

          {/* Receipt Summary */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-left space-y-2 text-sm">
            <div className="flex items-start justify-between gap-2">
              <span className="text-slate-500">Товар:</span>
              <span className="font-bold text-slate-900 text-right">{p.product_name}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Принято:</span>
              <span className="font-bold text-emerald-700 tabular-nums">
                {formatQty(p.current_qty, p.unit_name)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Склад:</span>
              <span className="font-semibold text-slate-800 text-right">
                {p.current_store_name}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Состояние:</span>
              <span className="font-semibold text-slate-800">{p.current_state}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Ответственный:</span>
              <span className="font-medium text-slate-700 text-right">
                {p.current_storage_responsible}
              </span>
            </div>
          </div>

          {/* Touch-friendly 48px Actions */}
          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              disabled={printing}
              onClick={() => handlePrint(p)}
              className="w-full h-12 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
            >
              {printing ? (
                <RotateCw className="w-5 h-5 animate-spin" />
              ) : (
                <Printer className="w-5 h-5" />
              )}
              Печать этикетки
            </button>

            <button
              type="button"
              onClick={() =>
                navigate(`/passports/${encodeURIComponent(p.passport_code)}`)
              }
              className="w-full h-12 rounded-xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-semibold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Eye className="w-5 h-5" />
              Открыть паспорт
            </button>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleReceiveMore}
                className="h-12 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold text-sm sm:text-base flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Принять ещё
              </button>

              <button
                type="button"
                onClick={() => navigate("/terminal")}
                className="h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-sm sm:text-base flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                В терминал
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // FULL-SCREEN OPERATION FORM
  // =========================================================================
  return (
    <div className="max-w-2xl mx-auto space-y-4 pb-6">
      {/* Header with Back Button */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="h-10 px-3 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold text-sm flex items-center gap-1.5 cursor-pointer self-start shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
          Назад
        </button>

        <div className="min-w-0 flex-1">
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 flex items-center gap-2 leading-tight">
            <ArrowDownToLine className="w-5 h-5 text-emerald-700 shrink-0" />
            <span>Принять товар / партию</span>
          </h1>
          {selectedStore && (
            <p className="text-xs text-slate-500 mt-0.5 break-words">
              Склад приемки: {selectedStore.name}
            </p>
          )}
        </div>
      </div>

      {/* Mode Switcher when incoming pending items exist */}
      {(matchingPending.length > 0 || (explicitPassport && explicitPassport.status === "IN_TRANSIT")) && (
        <div className="flex gap-2 p-1 bg-slate-100 border border-slate-200 rounded-xl">
          <button
            type="button"
            onClick={() => setMode("accept")}
            className={cn(
              "flex-1 h-10 px-3 rounded-lg text-sm font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer",
              mode === "accept"
                ? "bg-white text-emerald-800 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            )}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span className="truncate">
              Входящая ({matchingPending.length || 1})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setMode("direct")}
            className={cn(
              "flex-1 h-10 px-3 rounded-lg text-sm font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer",
              mode === "direct"
                ? "bg-white text-[#8B1D1D] shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            )}
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span className="truncate">От поставщика</span>
          </button>
        </div>
      )}

      {/* Main Form Card */}
      <form
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-4 shadow-xs"
      >
        {errorMessage && (
          <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-3 rounded-xl text-sm flex items-start gap-2">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Store & Product Selectors */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-slate-400" />
              Склад приемки
            </label>
            <select
              value={storeId}
              onChange={(e) => setStoreId(e.target.value)}
              disabled={Boolean(initialPassportId && selectedPending)}
              className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D] disabled:bg-slate-50"
            >
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.code ? `(${s.code})` : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
              <Package className="w-3.5 h-3.5 text-slate-400" />
              Товар
            </label>
            <select
              value={productId}
              onChange={(e) => setProductId(e.target.value)}
              disabled={Boolean(initialPassportId && selectedPending)}
              className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D] disabled:bg-slate-50"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.barcode})
                </option>
              ))}
            </select>
          </div>
        </div>

        {mode === "accept" && selectedPending ? (
          <>
            {matchingPending.length > 1 && (
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  Входящая партия (ожидает приемки)
                </label>
                <select
                  value={selectedPending.id}
                  onChange={(e) => {
                    const p = matchingPending.find((item) => item.id === e.target.value);
                    if (p) {
                      setSelectedPendingId(p.id);
                      setActualQty(formatDecimalInput(p.current_qty));
                      setState(p.current_state || "Охлажденное");
                    }
                  }}
                  className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm font-medium text-slate-800 focus:outline-none focus:border-emerald-700"
                >
                  {matchingPending.map((p) => (
                    <option key={p.id} value={p.id}>
                      Партия № {p.passport_code} • {formatQty(p.current_qty, p.unit_name)} • из «
                      {p.current_store_name}»
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Incoming Passport Summary Card */}
            <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-bold text-slate-900 text-sm">
                  Партия № {selectedPending.passport_code}
                </span>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">
                  Из «{selectedPending.current_store_name}»
                </span>
              </div>
              {selectedPending.parent_passport_code && (
                <div className="text-xs text-slate-600">
                  Выделена из партии №{" "}
                  <span className="font-mono font-bold text-slate-800">
                    {selectedPending.parent_passport_code}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between text-xs text-slate-600 pt-1">
                <span>
                  Отправлено:{" "}
                  <strong className="text-slate-900">
                    {formatQty(expectedQty, unitName)}
                  </strong>
                </span>
                <span>
                  Дата выработки:{" "}
                  <strong className="text-slate-800">
                    {formatProductionDate(selectedPending.production_date)}
                  </strong>
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <Scale className="w-3.5 h-3.5 text-slate-400" />
                  Фактическое количество ({unitName})
                </label>
                <div className="relative">
                  <input
                    type="number"
                    inputMode={isPiece ? "numeric" : "decimal"}
                    step={isPiece ? "1" : "any"}
                    min={isPiece ? "1" : "0.001"}
                    required
                    value={actualQty}
                    onKeyDown={isPiece ? blockNonIntegerKeys : undefined}
                    onChange={(e) => setActualQty(e.target.value)}
                    placeholder={isPiece ? "Целое число" : "Например: 198.5"}
                    className="w-full h-11 px-3.5 pr-12 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-emerald-700"
                  />
                  <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    {unitName}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  Состояние при приемке
                </label>
                <select
                  value={state}
                  onChange={(e) => setState(e.target.value)}
                  className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-emerald-700"
                >
                  {STATE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                  {!STATE_OPTIONS.includes(state) && <option value={state}>{state}</option>}
                </select>
              </div>
            </div>

            {deltaQty !== 0 && numActualQty > 0 && (
              <div
                className={cn(
                  "px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-between border",
                  deltaQty < 0
                    ? "bg-amber-50 border-amber-200 text-amber-800"
                    : "bg-emerald-50 border-emerald-200 text-emerald-800"
                )}
              >
                <span>
                  {deltaQty < 0
                    ? "Расхождение (усушка / потеря):"
                    : "Излишек при взвешивании:"}
                </span>
                <span className="font-mono font-bold">
                  {deltaQty > 0 ? `+${formatQty(deltaQty, unitName)}` : formatQty(deltaQty, unitName)}
                </span>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <Scale className="w-3.5 h-3.5 text-slate-400" />
                  Количество ({unitName})
                </label>
                <div className="relative">
                  <input
                    type="number"
                    inputMode={isPiece ? "numeric" : "decimal"}
                    step={isPiece ? "1" : "any"}
                    min={isPiece ? "1" : "0.001"}
                    required
                    value={qty}
                    onKeyDown={isPiece ? blockNonIntegerKeys : undefined}
                    onChange={(e) => setQty(e.target.value)}
                    placeholder={isPiece ? "Целое число" : "Например: 700"}
                    className="w-full h-11 px-3.5 pr-12 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
                  />
                  <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    {unitName}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  Состояние
                </label>
                <select
                  value={state}
                  onChange={(e) => setState(e.target.value)}
                  className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                >
                  {STATE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  Номер партии / накладная
                </label>
                <input
                  type="text"
                  required
                  value={batchNumber}
                  onChange={(e) => setBatchNumber(e.target.value)}
                  placeholder="Например: П-20261124"
                  className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                  Дата выработки
                </label>
                <input
                  type="date"
                  required
                  value={productionDate}
                  onChange={(e) => setProductionDate(e.target.value)}
                  className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Источник / Поставщик
              </label>
              <input
                type="text"
                value={fromLocation}
                onChange={(e) => setFromLocation(e.target.value)}
                placeholder="Например: Фермерское хозяйство «Бахор»"
                className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
              />
            </div>

            {selectedProduct && (
              <ProductConfiguredAttributesFields
                attributes={selectedProduct.configured_attributes}
                mode="INBOUND"
                values={customAttrValues}
                onChange={(k, v) =>
                  setCustomAttrValues((prev) => ({ ...prev, [k]: v }))
                }
              />
            )}
          </>
        )}

        <div className="space-y-1.5">
          <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
            <User className="w-3.5 h-3.5 text-slate-400" />
            Ответственный за приемку
          </label>
          <input
            type="text"
            required
            value={storageResponsible}
            onChange={(e) => setStorageResponsible(e.target.value)}
            placeholder="ФИО кладовщика"
            className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
            Примечание (опционально)
          </label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Температура, комментарии при приемке..."
            className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
          />
        </div>

        {/* Sticky/Full-width Action Footer */}
        <div className="pt-2 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 border-t border-slate-100">
          <button
            type="button"
            onClick={() => navigate(-1)}
            disabled={isBusy}
            className="h-12 px-5 rounded-xl text-base md:text-sm font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 cursor-pointer"
          >
            Отмена
          </button>
          <button
            type="submit"
            disabled={isBusy}
            className={cn(
              "h-12 px-6 rounded-xl text-base font-bold text-white shadow-xs flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60",
              mode === "accept"
                ? "bg-emerald-700 hover:bg-emerald-800"
                : "bg-[#8B1D1D] hover:bg-[#701515]"
            )}
          >
            {isBusy ? (
              <>
                <RotateCw className="w-5 h-5 animate-spin" />
                Оформление...
              </>
            ) : mode === "accept" ? (
              <>
                <ShieldCheck className="w-5 h-5" />
                Подтвердить приемку
              </>
            ) : (
              <>
                <ArrowDownToLine className="w-5 h-5" />
                Оформить приход
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
