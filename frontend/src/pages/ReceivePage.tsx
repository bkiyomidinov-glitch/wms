import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Eye,
  MapPin,
  Package,
  Plus,
  Printer,
  RotateCw,
  Scale,
  Search,
  ShieldCheck,
  Truck,
  User,
  X,
} from "lucide-react";
import { ResponsibleSelect } from "@/components/common/ResponsibleSelect";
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
import type { PassportRead, Product, Store, Supplier } from "@/types/api";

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
  const [productSearch, setProductSearch] = useState<string>("");

  // Accept incoming mode states
  const [pendingSearch, setPendingSearch] = useState<string>("");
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
  const [fromLocation, setFromLocation] = useState<string>("");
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

  const { data: stores = [] } = useQuery<Store[]>({
    queryKey: ["stores"],
    queryFn: () => apiRequest<Store[]>("/api/v1/stores"),
  });

  const { data: suppliers = [] } = useQuery<Supplier[]>({
    queryKey: ["suppliers"],
    queryFn: () => apiRequest<Supplier[]>("/api/v1/suppliers"),
  });

  const { data: products = [], isFetching: productsLoading } = useQuery<Product[]>({
    queryKey: ["products", "receive-picker"],
    queryFn: () => apiRequest<Product[]>("/api/v1/products?limit=500"),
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

  useEffect(() => {
    if (!storageResponsible && user?.full_name) {
      setStorageResponsible(user.full_name);
    }
    if (!fromLocation && suppliers.length > 0) {
      setFromLocation(suppliers[0].name);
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
    suppliers,
    products,
    user,
    initialStoreId,
    initialProductId,
    initialPassportId,
    storeId,
    productId,
    fromLocation,
    storageResponsible,
  ]);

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

  // Incoming items waiting at chosen receiving store
  const storePendingList = useMemo(() => {
    return effectiveInTransit.filter(
      (p) => !storeId || p.pending_target_store_id === storeId
    );
  }, [effectiveInTransit, storeId]);

  const filteredPendingList = useMemo(() => {
    const q = pendingSearch.trim().toLowerCase();
    if (!q) return storePendingList;
    return storePendingList.filter(
      (p) =>
        p.passport_code.toLowerCase().includes(q) ||
        p.product_name.toLowerCase().includes(q) ||
        (p.product_barcode && p.product_barcode.includes(q)) ||
        (p.current_store_name && p.current_store_name.toLowerCase().includes(q))
    );
  }, [storePendingList, pendingSearch]);

  useEffect(() => {
    if (initialPassportId) return;
    if (initialProductId) {
      const match = storePendingList.filter((p) => p.product_id === initialProductId);
      if (match.length > 0) {
        setMode("accept");
        setSelectedPendingId(match[0].id);
        setActualQty(formatDecimalInput(match[0].current_qty));
        setState(match[0].current_state || "Охлажденное");
        return;
      }
    }
    if (mode === "accept" && storePendingList.length > 0) {
      const current =
        storePendingList.find((p) => p.id === selectedPendingId) || storePendingList[0];
      setSelectedPendingId(current.id);
      setActualQty(formatDecimalInput(current.current_qty));
      setState(current.current_state || "Охлажденное");
    }
  }, [storeId, initialProductId, initialPassportId, storePendingList.length]);

  const selectedPending =
    storePendingList.find((p) => p.id === selectedPendingId) ||
    (explicitPassport && explicitPassport.status === "IN_TRANSIT" ? explicitPassport : null) ||
    storePendingList[0] ||
    null;

  const activeProducts = useMemo(() => products.filter((p) => p.is_active), [products]);

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const list = !q
      ? activeProducts
      : activeProducts.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.barcode.toLowerCase().includes(q) ||
            (p.sku && p.sku.toLowerCase().includes(q))
        );
    // Keep currently selected product visible on top when no active search hides it
    if (!q && productId) {
      const sel = list.find((p) => p.id === productId);
      if (sel) {
        return [sel, ...list.filter((p) => p.id !== productId)];
      }
    }
    return list;
  }, [activeProducts, productSearch, productId]);

  const selectedProduct = products.find((p) => p.id === productId) || null;
  const selectedStore = stores.find((s) => s.id === storeId) || null;

  const isPiece =
    mode === "accept"
      ? selectedPending?.unit_name?.toLowerCase() === "шт"
      : selectedProduct?.base_unit?.code === "pcs" ||
        selectedProduct?.base_unit?.name?.toLowerCase() === "шт";
  const unitName =
    mode === "accept"
      ? selectedPending?.unit_name || "кг"
      : selectedProduct?.base_unit?.name || "кг";

  const expectedQty = Number(selectedPending?.current_qty || 0);
  const numActualQty = Number(actualQty.replace(",", ".") || 0);
  const numDirectQty = Number(qty.replace(",", ".") || 0);
  const deltaQty = mode === "accept" && selectedPending ? numActualQty - expectedQty : 0;

  const directMutation = useMutation({
    mutationFn: async () => {
      if (!storeId) throw new Error("Выберите склад приемки");
      if (!productId) throw new Error("Выберите товар из списка");
      if (numDirectQty <= 0) throw new Error("Укажите количество больше 0");
      if (isPiece && !Number.isInteger(numDirectQty)) {
        throw new Error("Для штучного товара введите целое число");
      }
      if (!batchNumber.trim()) throw new Error("Укажите номер партии");
      if (!productionDate) throw new Error("Укажите дату выработки");
      if (!fromLocation.trim()) throw new Error("Выберите поставщика / источник");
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
          from_location_name: fromLocation.trim(),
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
  // LOGICAL 3-BLOCK FULL-SCREEN FORM (Route -> Search & Select -> Details)
  // =========================================================================
  return (
    <div className="max-w-3xl mx-auto space-y-4 pb-8">
      {/* Header */}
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
          <p className="text-xs text-slate-500 mt-0.5 break-words">
            Выберите откуда и куда принимаете, найдите товар или входящую партию
          </p>
        </div>
      </div>

      {/* Mode Switcher when incoming pending items exist */}
      {(effectiveInTransit.length > 0 || (explicitPassport && explicitPassport.status === "IN_TRANSIT")) && (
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
              Входящие со складов ({storePendingList.length})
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
            <Truck className="w-4 h-4 shrink-0" />
            <span className="truncate">От поставщика</span>
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-3 rounded-xl text-sm flex items-start gap-2">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* BLOCK 1: ROUTE (Откуда -> Куда) */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                <Truck className="w-3.5 h-3.5 text-slate-400" />
                {mode === "accept" ? "Откуда (склад-отправитель)" : "Откуда (Поставщик)"}
              </label>

              {mode === "accept" ? (
                <div className="h-11 px-3.5 bg-slate-50 border border-slate-200 rounded-xl text-base md:text-sm font-semibold text-slate-800 flex items-center">
                  {selectedPending?.current_store_name || "Другой склад компании"}
                </div>
              ) : (
                <select
                  value={fromLocation}
                  onChange={(e) => setFromLocation(e.target.value)}
                  required
                  className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm font-medium text-slate-800 focus:outline-none focus:border-[#8B1D1D] cursor-pointer"
                >
                  <option value="">-- Выберите поставщика --</option>
                  {fromLocation && !suppliers.some((s) => s.name === fromLocation) && (
                    <option value={fromLocation}>{fromLocation}</option>
                  )}
                  {suppliers.map((sup) => (
                    <option key={sup.id} value={sup.name}>
                      {sup.name}
                      {sup.code ? ` (${sup.code})` : ""}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="space-y-1">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-emerald-700" />
                Куда (склад приемки) →
              </label>
              <select
                value={storeId}
                onChange={(e) => setStoreId(e.target.value)}
                disabled={Boolean(initialPassportId && selectedPending && mode === "accept")}
                className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm font-medium text-slate-800 focus:outline-none focus:border-[#8B1D1D] disabled:bg-slate-50 cursor-pointer"
              >
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.code ? `(${s.code})` : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* BLOCK 2: SEARCH & PICKER */}
        {mode === "accept" ? (
          !initialPassportId && (
            <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <Search className="w-3.5 h-3.5 text-emerald-700" />
                  Найти входящую партию ({filteredPendingList.length})
                </span>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={pendingSearch}
                  onChange={(e) => setPendingSearch(e.target.value)}
                  placeholder="Номер партии, товар, штрихкод или склад..."
                  className="w-full h-11 pl-10 pr-10 bg-slate-50 border border-slate-300 rounded-xl text-base md:text-sm text-slate-900 focus:outline-none focus:bg-white focus:border-emerald-700"
                />
                {pendingSearch && (
                  <button
                    type="button"
                    onClick={() => setPendingSearch("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-60 overflow-y-auto bg-white">
                {filteredPendingList.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    На выбранном складе нет входящих партий
                  </div>
                ) : (
                  filteredPendingList.map((p) => {
                    const isSel = selectedPending?.id === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setSelectedPendingId(p.id);
                          setActualQty(formatDecimalInput(p.current_qty));
                          setState(p.current_state || "Охлажденное");
                        }}
                        className={cn(
                          "w-full p-3 text-left flex items-center gap-3 transition-colors cursor-pointer",
                          isSel ? "bg-emerald-50/70" : "hover:bg-slate-50"
                        )}
                      >
                        <div
                          className={cn(
                            "w-6 h-6 rounded-md border flex items-center justify-center shrink-0 transition-colors",
                            isSel
                              ? "bg-emerald-700 border-emerald-700 text-white"
                              : "bg-white border-slate-300"
                          )}
                        >
                          {isSel && <Check className="w-4 h-4 stroke-[2.5]" />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-mono font-bold text-sm text-slate-900">
                            Партия № {p.passport_code}
                          </div>
                          <div className="text-xs font-medium text-slate-700 truncate">
                            {p.product_name} • из «{p.current_store_name}»
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-sm font-extrabold text-emerald-700 tabular-nums">
                            {formatQty(p.current_qty, p.unit_name)}
                          </div>
                          <div className="text-[11px] text-slate-500">{p.current_state}</div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )
        ) : (
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                <Search className="w-3.5 h-3.5 text-[#8B1D1D]" />
                Найти и выбрать товар ({filteredProducts.length})
              </span>
              {selectedProduct && (
                <span className="text-xs font-bold text-[#8B1D1D] bg-red-50 px-2.5 py-0.5 rounded-lg border border-red-100">
                  Выбран: {selectedProduct.name}
                </span>
              )}
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                placeholder="Название товара, штрихкод (напр. 4870...) или артикул..."
                className="w-full h-11 pl-10 pr-10 bg-slate-50 border border-slate-300 rounded-xl text-base md:text-sm text-slate-900 focus:outline-none focus:bg-white focus:border-[#8B1D1D]"
              />
              {productSearch && (
                <button
                  type="button"
                  onClick={() => setProductSearch("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-60 overflow-y-auto bg-white">
              {productsLoading && activeProducts.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  Загрузка каталога товаров...
                </div>
              ) : filteredProducts.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  По запросу «{productSearch}» товары не найдены
                </div>
              ) : (
                filteredProducts.map((p) => {
                  const isSel = productId === p.id;
                  const unit = p.base_unit?.name || "кг";
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setProductId(p.id);
                        setCustomAttrValues({});
                      }}
                      className={cn(
                        "w-full p-3 text-left flex items-center gap-3 transition-colors cursor-pointer",
                        isSel ? "bg-[#8B1D1D]/5" : "hover:bg-slate-50"
                      )}
                    >
                      <div
                        className={cn(
                          "w-6 h-6 rounded-md border flex items-center justify-center shrink-0 transition-colors",
                          isSel
                            ? "bg-[#8B1D1D] border-[#8B1D1D] text-white"
                            : "bg-white border-slate-300"
                        )}
                      >
                        {isSel && <Check className="w-4 h-4 stroke-[2.5]" />}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-bold text-slate-900 truncate">{p.name}</div>
                        <div className="text-xs font-mono text-slate-500">
                          ШК: {p.barcode}
                          {p.category?.name ? ` • ${p.category.name}` : ""}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-xs font-mono font-bold text-slate-700">
                          {unit}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* BLOCK 3: OPERATION DETAILS & SUBMIT */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-4 shadow-xs">
          {mode === "accept" && selectedPending ? (
            <>
              <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-mono font-bold text-slate-900 text-sm">
                    Партия № {selectedPending.passport_code} • {selectedPending.product_name}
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
                    {deltaQty > 0
                      ? `+${formatQty(deltaQty, unitName)}`
                      : formatQty(deltaQty, unitName)}
                  </span>
                </div>
              )}
            </>
          ) : (
            <>
              {selectedProduct && (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0 flex items-center gap-2">
                    <Package className="w-4 h-4 text-[#8B1D1D] shrink-0" />
                    <span className="font-bold text-sm text-slate-900 truncate">
                      {selectedProduct.name}
                    </span>
                  </div>
                  <span className="font-mono text-xs text-slate-500 shrink-0">
                    {selectedProduct.barcode} • {unitName}
                  </span>
                </div>
              )}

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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1 border-t border-slate-100">
            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-slate-400" />
                Ответственный за хранение / приемку
              </label>
              <ResponsibleSelect
                value={storageResponsible}
                onChange={setStorageResponsible}
                focusBorderClassName={
                  mode === "accept" ? "focus:border-emerald-700" : "focus:border-[#8B1D1D]"
                }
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
          </div>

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
              disabled={isBusy || (mode === "direct" && !selectedProduct)}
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
        </div>
      </form>
    </div>
  );
}
