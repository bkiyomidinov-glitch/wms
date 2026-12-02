import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowRight,
  CheckCircle2,
  ChefHat,
  FileText,
  Layers,
  Package,
  Plus,
  ScanBarcode,
  Search,
  Send,
  Split,
  Truck,
  Warehouse,
  X,
} from "lucide-react";
import { apiRequest } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, formatQty, pluralizeRu } from "@/lib/utils";
import type {
  PassportRead,
  Product,
  Store,
  StoreInventorySummary,
  WaybillPassportRead,
} from "@/types/api";

const BATCH_STATUS_BADGES: Record<
  string,
  { label: string; cls: string; icon: "stock" | "transit" | "prod" | "done" }
> = {
  IN_STOCK: {
    label: "На складе",
    cls: "bg-emerald-50 text-emerald-700 border-emerald-200",
    icon: "stock",
  },
  IN_PRODUCTION: {
    label: "В производстве",
    cls: "bg-blue-50 text-blue-700 border-blue-200",
    icon: "prod",
  },
  IN_TRANSIT: {
    label: "В пути",
    cls: "bg-amber-50 text-amber-700 border-amber-200",
    icon: "transit",
  },
  PROCESSED: {
    label: "Переработан",
    cls: "bg-purple-50 text-purple-700 border-purple-200",
    icon: "done",
  },
  DEPLETED: {
    label: "Исчерпан",
    cls: "bg-slate-100 text-slate-600 border-slate-200",
    icon: "done",
  },
  SHIPPED: {
    label: "Отгружен",
    cls: "bg-slate-100 text-slate-700 border-slate-300",
    icon: "done",
  },
};

export function TerminalPage({ onNavigate }: { onNavigate?: (route: any) => void }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const searchInputRef = useRef<HTMLInputElement>(null);

  const canInbound = useMemo(() => {
    if (!user) return false;
    if (user.role === "SUPER_ADMIN" || user.role === "DIRECTOR") return true;
    return Boolean(user.permissions?.can_inbound);
  }, [user]);

  const canOutbound = useMemo(() => {
    if (!user) return false;
    if (user.role === "SUPER_ADMIN" || user.role === "DIRECTOR") return true;
    return Boolean(user.permissions?.can_outbound);
  }, [user]);

  const canProcess = useMemo(() => {
    if (!user) return false;
    if (user.role === "SUPER_ADMIN" || user.role === "DIRECTOR") return true;
    return Boolean(user.permissions?.can_process);
  }, [user]);

  const [searchQuery, setSearchQuery] = useState("");
  const [activeProduct, setActiveProduct] = useState<Product | null>(null);
  const [activePassport, setActivePassport] = useState<PassportRead | null>(null);
  const [activeWaybill, setActiveWaybill] = useState<WaybillPassportRead | null>(null);
  const [matchedProducts, setMatchedProducts] = useState<Product[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>("");
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Accessible stores for current employee
  const { data: accessibleStores = [] } = useQuery<Store[]>({
    queryKey: ["stores"],
    queryFn: () => apiRequest<Store[]>("/api/v1/stores"),
  });

  // Live store stock summary from unified passport kernel
  const { data: storesSummary = [] } = useQuery<StoreInventorySummary[]>({
    queryKey: ["stores", "inventory-summary"],
    queryFn: () => apiRequest<StoreInventorySummary[]>("/api/v1/stores/inventory-summary"),
  });

  // In-transit pending receipts
  const { data: inTransitPassports = [] } = useQuery<PassportRead[]>({
    queryKey: ["passports", "in-transit"],
    queryFn: () => apiRequest<PassportRead[]>("/api/v1/passports/in-transit"),
    refetchInterval: 5000,
  });

  const hasStoreAccess = (storeId?: string | null) => {
    if (!user || !storeId) return false;
    if (user.role === "SUPER_ADMIN" || user.role === "DIRECTOR") return true;
    return accessibleStores.some((s) => s.id === storeId);
  };

  const getStoreProductInfo = (storeId: string, productId: string) => {
    const storeSummary = storesSummary.find((s) => s.id === storeId);
    const prodSummary = storeSummary?.products.find((p) => p.product_id === productId);
    const stock = prodSummary ? Number(prodSummary.current_store_stock || 0) : 0;
    return { stock };
  };

  const getPendingForStoreProduct = (storeId: string, productId: string) => {
    return inTransitPassports.filter(
      (p) => p.pending_target_store_id === storeId && p.product_id === productId
    );
  };

  const pickBestStoreForProduct = (prod: Product, currentChosenStoreId?: string) => {
    if (accessibleStores.length === 0) return "";
    if (accessibleStores.length === 1) return accessibleStores[0].id;

    if (
      currentChosenStoreId &&
      accessibleStores.some((s) => s.id === currentChosenStoreId)
    ) {
      const info = getStoreProductInfo(currentChosenStoreId, prod.id);
      const pending = getPendingForStoreProduct(currentChosenStoreId, prod.id);
      if (info.stock > 0 || pending.length > 0) {
        return currentChosenStoreId;
      }
    }

    const primaryId = user?.store_id;
    if (primaryId && accessibleStores.some((s) => s.id === primaryId)) {
      const primaryInfo = getStoreProductInfo(primaryId, prod.id);
      const primaryPending = getPendingForStoreProduct(primaryId, prod.id);
      if (primaryInfo.stock > 0 || primaryPending.length > 0) {
        return primaryId;
      }
    }

    let bestStoreWithStock: { id: string; stock: number } | null = null;
    for (const st of accessibleStores) {
      const info = getStoreProductInfo(st.id, prod.id);
      if (info.stock > 0 && (!bestStoreWithStock || info.stock > bestStoreWithStock.stock)) {
        bestStoreWithStock = { id: st.id, stock: info.stock };
      }
    }
    if (bestStoreWithStock) return bestStoreWithStock.id;

    for (const st of accessibleStores) {
      if (getPendingForStoreProduct(st.id, prod.id).length > 0) {
        return st.id;
      }
    }

    return primaryId && accessibleStores.some((s) => s.id === primaryId)
      ? primaryId
      : accessibleStores[0].id;
  };

  const selectProduct = (prod: Product) => {
    setActivePassport(null);
    setActiveWaybill(null);
    setActiveProduct(prod);
    const chosenStore = pickBestStoreForProduct(prod, selectedStoreId);
    setSelectedStoreId(chosenStore);
  };

  const handleSearch = async (queryToSearch?: string) => {
    const q = (queryToSearch ?? searchQuery).trim();
    if (!q) return;

    setSearchError(null);
    setSearchLoading(true);

    try {
      const upperQ = q.toUpperCase();
      const isExplicitWaybill = upperQ.startsWith("DOC:") || upperQ.startsWith("WB:");

      // 0. Если отсканирован QR накладной (DOC:... / WB:...)
      if (isExplicitWaybill) {
        try {
          const foundWb = await apiRequest<WaybillPassportRead>(
            `/api/v1/passports/waybill-passport?batch_number=${encodeURIComponent(q)}`
          );
          setActiveWaybill(foundWb);
          setActivePassport(null);
          setActiveProduct(null);
          setMatchedProducts([]);
          return;
        } catch {
          // fallback below
        }
      }

      // 1. Точный поиск по номеру партии / QR-коду (с отсечением PKZ:)
      const passportLookup = upperQ.startsWith("PKZ:") ? q.slice(4).trim() : q;
      if (passportLookup) {
        try {
          const foundPassport = await apiRequest<PassportRead>(
            `/api/v1/passports/${encodeURIComponent(passportLookup)}`
          );
          setActivePassport(foundPassport);
          setActiveWaybill(null);
          setActiveProduct(null);
          setMatchedProducts([]);
          return;
        } catch {
          // Не номер партии — ищем товар или накладную
        }
      }

      // 2. Поиск товара по штрихкоду
      try {
        const prod = await apiRequest<Product>(
          `/api/v1/products/barcode/${encodeURIComponent(q)}`
        );
        setMatchedProducts([prod]);
        selectProduct(prod);
        return;
      } catch {
        // Не точный штрихкод — ищем накладную или товар по названию
      }

      // 3. Поиск по номеру накладной (batch_number)
      try {
        const foundWb = await apiRequest<WaybillPassportRead>(
          `/api/v1/passports/waybill-passport?batch_number=${encodeURIComponent(q)}`
        );
        setActiveWaybill(foundWb);
        setActivePassport(null);
        setActiveProduct(null);
        setMatchedProducts([]);
        return;
      } catch {
        // Не номер накладной — ищем товар по названию / SKU
      }

      // 4. Поиск товара по названию / коду
      const prodMatches = await apiRequest<Product[]>(
        `/api/v1/products?search=${encodeURIComponent(q)}&limit=20`
      );
      if (prodMatches && prodMatches.length > 0) {
        const exactName = prodMatches.find(
          (item) =>
            item.name.toLowerCase() === q.toLowerCase() ||
            item.sku.toLowerCase() === q.toLowerCase()
        );
        const picked = exactName || prodMatches[0];
        setMatchedProducts(prodMatches);
        selectProduct(picked);
        return;
      }

      setActivePassport(null);
      setActiveWaybill(null);
      setActiveProduct(null);
      setMatchedProducts([]);
      setSearchError(`Товар, партия или накладная по запросу «${q}» не найдены`);
    } catch {
      setSearchError("Ошибка при выполнении поиска");
    } finally {
      setSearchLoading(false);
    }
  };

  const selectedStore =
    accessibleStores.find((s) => s.id === selectedStoreId) ||
    accessibleStores[0] ||
    null;

  const { stock: currentStoreStock } =
    activeProduct && selectedStore
      ? getStoreProductInfo(selectedStore.id, activeProduct.id)
      : { stock: 0 };

  const pendingForCurrent =
    activeProduct && selectedStore
      ? getPendingForStoreProduct(selectedStore.id, activeProduct.id)
      : [];

  const pendingTotalQty = pendingForCurrent.reduce(
    (sum, p) => sum + Number(p.current_qty || 0),
    0
  );

  const unitName = activeProduct?.base_unit?.name || "кг";

  const renderBatchStatusBadge = (status: string) => {
    const cfg = BATCH_STATUS_BADGES[status] || {
      label: status,
      cls: "bg-slate-100 text-slate-700 border-slate-200",
      icon: "done" as const,
    };
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold border",
          cfg.cls
        )}
      >
        {cfg.icon === "stock" && <CheckCircle2 className="w-3 h-3" />}
        {cfg.icon === "prod" && <ChefHat className="w-3 h-3" />}
        {cfg.icon === "transit" && <Truck className="w-3 h-3" />}
        {cfg.icon === "done" && <Split className="w-3 h-3" />}
        <span>{cfg.label}</span>
      </span>
    );
  };

  const canAcceptBatch =
    Boolean(activePassport) &&
    activePassport!.status === "IN_TRANSIT" &&
    canInbound &&
    hasStoreAccess(activePassport!.pending_target_store_id);

  const isBatchActive =
    Boolean(activePassport) &&
    (activePassport!.status === "IN_STOCK" ||
      activePassport!.status === "IN_PRODUCTION") &&
    Number(activePassport!.current_qty) > 0;

  const canOutboundBatch =
    isBatchActive && canOutbound && hasStoreAccess(activePassport!.current_store_id);

  const canProcessBatch =
    isBatchActive && canProcess && hasStoreAccess(activePassport!.current_store_id);

  const pendingCountWord = pluralizeRu(inTransitPassports.length, [
    "партия",
    "партии",
    "партий",
  ]);

  return (
    <div className="max-w-5xl mx-auto space-y-4 sm:space-y-5">
      {/* Header & Two Main Action Buttons (Full-width touch grid on mobile) */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Терминал операций
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Сканируйте штрихкод товара, номер партии / накладной или QR-код
          </p>
        </div>

        {(canInbound || (canOutbound && accessibleStores.length > 0)) && (
          <div className="grid grid-cols-2 gap-2.5 md:flex md:items-center md:gap-2.5 shrink-0">
            {canInbound && (
              <button
                type="button"
                onClick={() => navigate("/terminal/receive")}
                className="h-12 md:h-10 px-4 rounded-xl bg-[#8B1D1D] hover:bg-[#721717] text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span>Принять</span>
              </button>
            )}

            {canOutbound && accessibleStores.length > 0 && (
              <button
                type="button"
                onClick={() => navigate("/terminal/dispatch")}
                className="h-12 md:h-10 px-4 rounded-xl bg-slate-900 hover:bg-black text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
              >
                <Send className="w-4 h-4 shrink-0" />
                <span>Отправить</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Pending Receipts Notification Banner */}
      {inTransitPassports.length > 0 && (
        <div className="p-3.5 bg-amber-50/85 border border-amber-200/90 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs sm:text-sm shadow-2xs">
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-ping shrink-0" />
            <span className="font-bold text-amber-900">
              Ожидают приемки на складах: {inTransitPassports.length} {pendingCountWord}
            </span>
          </div>
          <button
            type="button"
            onClick={() => (onNavigate ? onNavigate("pending") : navigate("/pending"))}
            className="h-10 sm:h-9 px-4 rounded-xl bg-[#8B1D1D] hover:bg-[#721717] text-white text-xs sm:text-sm font-bold cursor-pointer shadow-xs transition-colors shrink-0 text-center"
          >
            Перейти к приемке
          </button>
        </div>
      )}

      {/* Clean Search / Scanner Bar (Submit via Enter or Find only - zero live dropdown) */}
      <div className="p-3.5 sm:p-4 bg-white rounded-2xl border border-slate-200 shadow-xs space-y-3">
        <div className="flex gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleSearch();
                }
              }}
              placeholder="Штрихкод товара, № партии или накладной"
              className="w-full h-12 pl-10 pr-10 text-base md:text-sm font-mono font-medium bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-[#8B1D1D] transition-all placeholder:font-sans"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setActiveProduct(null);
                  setActivePassport(null);
                  setActiveWaybill(null);
                  setMatchedProducts([]);
                  setSearchError(null);
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
                aria-label="Очистить поиск"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={searchLoading || !searchQuery.trim()}
            onClick={() => handleSearch()}
            className="h-12 px-4 sm:px-5 rounded-xl bg-[#8B1D1D] hover:bg-[#721717] text-white text-sm font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed shrink-0"
          >
            <ScanBarcode className="w-4 h-4 shrink-0" />
            <span>Найти</span>
          </button>
        </div>

        {/* Multiple different product search hits switcher */}
        {matchedProducts.length > 1 && !activePassport && !activeWaybill && (
          <div className="flex items-center gap-1.5 flex-wrap pt-1">
            <span className="text-[11px] text-slate-500">Найдено товаров:</span>
            {matchedProducts.map((mp) => (
              <button
                key={mp.id}
                type="button"
                onClick={() => selectProduct(mp)}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors",
                  activeProduct?.id === mp.id
                    ? "bg-[#8B1D1D] text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                )}
              >
                {mp.name}
              </button>
            ))}
          </div>
        )}

        {searchError && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs sm:text-sm flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
            <span>{searchError}</span>
          </div>
        )}
      </div>

      {/* CARD MODE C: WAYBILL / INVOICE CARD INSIDE TERMINAL */}
      {activeWaybill && (() => {
        const waybillActivePassports = activeWaybill.passports.filter(
          (p) =>
            (p.status === "IN_STOCK" || p.status === "IN_PRODUCTION") &&
            Number(p.current_qty) > 0
        );
        const activeStoreIds = new Set(waybillActivePassports.map((p) => p.current_store_id));
        const singleStoreId =
          activeStoreIds.size === 1 ? waybillActivePassports[0]?.current_store_id : null;
        const waybillTotalStrings = Object.entries(activeWaybill.totals_by_unit || {}).map(
          ([u, val]) => formatQty(val, u)
        );

        return (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 sm:px-6 sm:py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/60">
              <div className="flex items-center gap-3 flex-wrap">
                <div className="w-10 h-10 rounded-xl bg-[#8B1D1D] text-white flex items-center justify-center shadow-2xs shrink-0">
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-lg md:text-xl font-bold font-mono text-slate-900 tracking-tight">
                      Накладная {activeWaybill.batch_number}
                    </h2>
                    <span className="px-2 py-0.5 rounded-lg bg-white border border-slate-200 text-[11px] font-mono text-slate-600">
                      {activeWaybill.qr_payload}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                    <span>Активных партий: {activeWaybill.active_passports} из {activeWaybill.total_passports}</span>
                    {waybillTotalStrings.length > 0 && (
                      <>
                        <span>•</span>
                        <span className="font-mono font-bold text-[#8B1D1D]">
                          {waybillTotalStrings.join(" + ")}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {singleStoreId && canOutbound && hasStoreAccess(singleStoreId) && (
                  <button
                    type="button"
                    onClick={() =>
                      navigate(
                        `/warehouses/${singleStoreId}/dispatch?batch=${encodeURIComponent(activeWaybill.batch_number)}`,
                        {
                          state: {
                            waybillBatchNumber: activeWaybill.batch_number,
                            waybillPassports: waybillActivePassports,
                          },
                        }
                      )
                    }
                    className="h-10 sm:h-9 px-3.5 rounded-xl bg-[#8B1D1D] hover:bg-[#721717] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Отправить все</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() =>
                    navigate(`/waybills/${encodeURIComponent(activeWaybill.batch_number)}`)
                  }
                  className="h-10 sm:h-9 px-3.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 hover:text-[#8B1D1D] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
                >
                  <span>Паспорт накладной</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="divide-y divide-slate-100">
              {activeWaybill.passports.map((p) => {
                const pActive =
                  (p.status === "IN_STOCK" || p.status === "IN_PRODUCTION") &&
                  Number(p.current_qty) > 0;
                const pCanProcess = pActive && canProcess && hasStoreAccess(p.current_store_id);
                const pCanOutbound = pActive && canOutbound && hasStoreAccess(p.current_store_id);
                const pCanAccept =
                  p.status === "IN_TRANSIT" &&
                  canInbound &&
                  hasStoreAccess(p.pending_target_store_id);

                return (
                  <div
                    key={p.id}
                    className="p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/50 transition-colors"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-sm text-[#8B1D1D]">
                          Партия № {p.passport_code}
                        </span>
                        {renderBatchStatusBadge(p.status)}
                        <span className="font-mono font-bold text-sm text-slate-900">
                          {formatQty(p.current_qty, p.unit_name)}
                        </span>
                      </div>
                      <div className="text-sm font-semibold text-slate-900">
                        {p.product_name}{" "}
                        <span className="text-xs font-normal text-slate-500">
                          • {p.current_state} • {p.current_store_name}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {pCanProcess && (
                        <button
                          type="button"
                          onClick={() =>
                            navigate(`/terminal/process/${encodeURIComponent(p.passport_code)}`)
                          }
                          className="h-9 px-3 rounded-xl bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ChefHat className="w-3.5 h-3.5" />
                          <span>Переработка</span>
                        </button>
                      )}

                      {pCanOutbound && (
                        <button
                          type="button"
                          onClick={() =>
                            navigate(
                              `/warehouses/${p.current_store_id}/dispatch?passport=${encodeURIComponent(p.passport_code)}`,
                              {
                                state: {
                                  singlePassport: p,
                                  waybillBatchNumber: activeWaybill.batch_number,
                                  storeName: p.current_store_name,
                                },
                              }
                            )
                          }
                          className="h-9 px-3 rounded-xl bg-slate-900 hover:bg-black text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Отправить</span>
                        </button>
                      )}

                      {pCanAccept && (
                        <button
                          type="button"
                          onClick={() =>
                            navigate(`/terminal/receive?passportId=${encodeURIComponent(p.id)}`)
                          }
                          className="h-9 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ArrowDownToLine className="w-3.5 h-3.5" />
                          <span>Принять</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          navigate(`/passports/${encodeURIComponent(p.passport_code)}`)
                        }
                        className="h-9 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>Паспорт</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* CARD MODE A: SPECIFIC BATCH CARD INSIDE TERMINAL */}
      {activePassport && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-4 sm:px-6 sm:py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/60">
            <div className="flex items-center gap-3 flex-wrap">
              <div className="w-10 h-10 rounded-xl bg-[#8B1D1D] text-white flex items-center justify-center shadow-2xs shrink-0">
                <FileText className="w-5 h-5" />
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg md:text-xl font-bold font-mono text-slate-900 tracking-tight">
                  Партия № {activePassport.passport_code}
                </h2>
                {renderBatchStatusBadge(activePassport.status)}
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                navigate(`/passports/${encodeURIComponent(activePassport.passport_code)}`)
              }
              className="h-10 sm:h-9 px-3.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 hover:text-[#8B1D1D] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer self-stretch sm:self-auto shadow-2xs"
            >
              <span>Паспорт / Печать</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-4 sm:p-6 grid grid-cols-2 sm:grid-cols-4 gap-3.5 sm:gap-4">
            <div className="space-y-1">
              <div className="text-[11px] uppercase font-bold tracking-wider text-slate-400">
                Товар
              </div>
              <div className="text-sm font-bold text-slate-900">
                {activePassport.product_name}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] uppercase font-bold tracking-wider text-slate-400">
                Склад
              </div>
              <div className="text-sm font-semibold text-slate-800">
                {activePassport.status === "IN_TRANSIT" &&
                activePassport.pending_target_store_name
                  ? `${activePassport.current_store_name} → ${activePassport.pending_target_store_name}`
                  : activePassport.current_store_name}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] uppercase font-bold tracking-wider text-slate-400">
                Состояние
              </div>
              <div className="text-sm font-semibold text-slate-800">
                {activePassport.current_state}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] uppercase font-bold tracking-wider text-slate-400">
                Остаток
              </div>
              <div className="text-xl sm:text-2xl font-black font-mono text-[#8B1D1D]">
                {formatQty(activePassport.current_qty, activePassport.unit_name)}
              </div>
            </div>
          </div>

          <div className="p-4 sm:px-6 border-t border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="grid grid-cols-1 sm:flex sm:items-center gap-2.5 flex-wrap w-full sm:w-auto">
              {activePassport.status === "IN_TRANSIT" ? (
                canAcceptBatch ? (
                  <button
                    type="button"
                    onClick={() =>
                      navigate(`/terminal/receive?passportId=${activePassport.id}`)
                    }
                    className="h-12 sm:h-10 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
                  >
                    <ArrowDownToLine className="w-4 h-4" />
                    <span>Принять</span>
                  </button>
                ) : (
                  <span className="text-xs text-slate-500">
                    Ожидает приемки на складе «
                    {activePassport.pending_target_store_name || "..."}»
                  </span>
                )
              ) : isBatchActive ? (
                <>
                  {canOutboundBatch && (
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          `/terminal/dispatch?passportCode=${encodeURIComponent(
                            activePassport.passport_code
                          )}`
                        )
                      }
                      className="h-12 sm:h-10 px-4 rounded-xl bg-[#8B1D1D] hover:bg-[#721717] text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
                    >
                      <Send className="w-4 h-4" />
                      <span>Отправить</span>
                    </button>
                  )}

                  {canProcessBatch && (
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          `/terminal/process/${encodeURIComponent(activePassport.passport_code)}`
                        )
                      }
                      className="h-12 sm:h-10 px-4 rounded-xl bg-slate-900 hover:bg-black text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
                    >
                      <Layers className="w-4 h-4 text-amber-400" />
                      <span>Переработать</span>
                    </button>
                  )}
                </>
              ) : (
                <span className="text-xs text-slate-500">
                  Операции с завершенной партией недоступны
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CARD MODE B: MINIMALIST PRODUCT CARD (NO Переработка button here) */}
      {!activePassport && activeProduct && selectedStore && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-4 sm:px-6 sm:py-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 bg-slate-50/50">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-11 h-11 rounded-xl bg-[#8B1D1D]/10 text-[#8B1D1D] flex items-center justify-center border border-[#8B1D1D]/20 shrink-0">
                <Package className="w-6 h-6 stroke-[1.5]" />
              </div>
              <div className="min-w-0">
                <h2 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight truncate">
                  {activeProduct.name}
                </h2>
                <p className="text-xs text-slate-500 font-mono mt-0.5">
                  Штрихкод: {activeProduct.barcode}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Warehouse className="w-4 h-4 text-slate-400 shrink-0" />
              {accessibleStores.length > 1 ? (
                <select
                  value={selectedStore.id}
                  onChange={(e) => setSelectedStoreId(e.target.value)}
                  className="w-full sm:w-auto h-10 sm:h-9 px-3 bg-white border border-slate-300 rounded-xl text-sm sm:text-xs font-semibold text-slate-800 focus:outline-none focus:border-[#8B1D1D] cursor-pointer shadow-2xs"
                >
                  {accessibleStores.map((st) => {
                    const info = getStoreProductInfo(st.id, activeProduct.id);
                    return (
                      <option key={st.id} value={st.id}>
                        {st.name} ({formatQty(info.stock, unitName)})
                      </option>
                    );
                  })}
                </select>
              ) : (
                <span className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-800">
                  {selectedStore.name}
                </span>
              )}
            </div>
          </div>

          <div className="p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
            <div className="space-y-1">
              <div className="text-[11px] uppercase font-bold tracking-wider text-slate-400">
                Общий остаток на складе «{selectedStore.name}»
              </div>
              <div className="text-3xl font-black font-mono text-[#8B1D1D]">
                {formatQty(currentStoreStock, unitName)}
              </div>
            </div>

            {pendingForCurrent.length > 0 && (
              <div className="px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
                <ArrowDownToLine className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  Ожидается к принятию:{" "}
                  <strong className="font-mono">
                    {formatQty(pendingTotalQty, unitName)}
                  </strong>{" "}
                  ({pendingForCurrent.length} заяв.)
                </span>
              </div>
            )}
          </div>

          <div className="p-4 sm:px-6 border-t border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5 w-full sm:w-auto">
              {canInbound && (
                <button
                  type="button"
                  onClick={() =>
                    navigate(
                      `/terminal/receive?productId=${activeProduct.id}&storeId=${selectedStore.id}`
                    )
                  }
                  className="h-12 sm:h-10 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
                >
                  <ArrowDownToLine className="w-4 h-4" />
                  <span>Принять</span>
                </button>
              )}

              {currentStoreStock > 0 && canOutbound && (
                <button
                  type="button"
                  onClick={() =>
                    navigate(
                      `/terminal/dispatch?productId=${activeProduct.id}&storeId=${selectedStore.id}`
                    )
                  }
                  className="h-12 sm:h-10 px-4 rounded-xl bg-[#8B1D1D] hover:bg-[#721717] text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  <span>Отправить</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() =>
                navigate(`/warehouses/${selectedStore.id}/products/${activeProduct.id}`)
              }
              className="h-10 sm:h-auto text-xs font-semibold text-slate-600 hover:text-[#8B1D1D] inline-flex items-center justify-center sm:justify-start gap-1 transition-colors cursor-pointer"
            >
              <span>Паспорта товара</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Clean Empty State */}
      {!activePassport && !activeProduct && !searchLoading && (
        <div className="p-8 sm:p-12 text-center bg-white rounded-2xl border border-slate-200/90 shadow-2xs space-y-3">
          <div className="w-12 h-12 mx-auto rounded-full bg-slate-50 text-slate-400 flex items-center justify-center border border-slate-200">
            <ScanBarcode className="w-6 h-6 stroke-[1.5]" />
          </div>
          <h3 className="text-sm font-semibold text-slate-800">
            Терминал готов к работе
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Отсканируйте или введите штрихкод товара / номер партии и нажмите «Найти»
          </p>
        </div>
      )}
    </div>
  );
}
