import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  GitBranch,
  Layers,
  MapPin,
  Package,
  Printer,
  RotateCw,
  Scale,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  X,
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
  DispatchByProductResult,
  DispatchGroupResult,
  PassportDispatchResult,
  PassportRead,
  Product,
  Store,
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

interface SelectedDispatchItem {
  passport: PassportRead;
  qty: string;
  state: string;
}

type DispatchSuccessState =
  | { kind: "multi"; data: DispatchGroupResult }
  | { kind: "single"; data: PassportDispatchResult }
  | { kind: "product"; data: DispatchByProductResult };

export function DispatchPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const paramPassportCode = searchParams.get("passportCode") || "";
  const paramProductId = searchParams.get("productId") || "";
  const paramStoreId = searchParams.get("storeId") || "";

  const navState = location.state as {
    preselectedPassports?: PassportRead[];
    initialFromStoreId?: string;
  } | null;

  const activeMode: "single" | "product" | "multi" = paramPassportCode
    ? "single"
    : paramProductId && paramStoreId
      ? "product"
      : "multi";

  // Common UI / Success / Print state
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successState, setSuccessState] = useState<DispatchSuccessState | null>(null);
  const [printingSingle, setPrintingSingle] = useState(false);
  const [printingAll, setPrintingAll] = useState(false);

  // Stores & products lookup
  const { data: accessibleStores = [] } = useQuery<Store[]>({
    queryKey: ["stores"],
    queryFn: () => apiRequest<Store[]>("/api/v1/stores"),
  });

  const { data: allDestinationStores = [] } = useQuery<Store[]>({
    queryKey: ["stores", "all-destinations"],
    queryFn: () => apiRequest<Store[]>("/api/v1/stores?include_all=true"),
  });

  const { data: singlePassport, isLoading: loadingSingle } = useQuery<PassportRead>({
    queryKey: ["passports", "dispatch-target", paramPassportCode],
    queryFn: () =>
      apiRequest<PassportRead>(`/api/v1/passports/${encodeURIComponent(paramPassportCode)}`),
    enabled: activeMode === "single" && Boolean(paramPassportCode),
  });

  const { data: productObj } = useQuery<Product>({
    queryKey: ["products", "detail", paramProductId],
    queryFn: () =>
      apiRequest<Product>(`/api/v1/products/${encodeURIComponent(paramProductId)}`),
    enabled: activeMode === "product" && Boolean(paramProductId),
  });

  const { data: productStorePassports = [] } = useQuery<PassportRead[]>({
    queryKey: ["store-product-passports", paramStoreId, paramProductId],
    queryFn: () =>
      apiRequest<PassportRead[]>(
        `/api/v1/stores/${paramStoreId}/products/${paramProductId}/passports`
      ),
    enabled: activeMode === "product" && Boolean(paramStoreId) && Boolean(paramProductId),
  });

  // =========================================================================
  // MULTI DISPATCH STATE (Terminal "Отправить" & Processing Group Handoff)
  // =========================================================================
  const [fromStoreId, setFromStoreId] = useState<string>("");
  const [toStoreId, setToStoreId] = useState<string>("");
  const [searchInput, setSearchInput] = useState<string>("");
  const [debouncedQuery, setDebouncedQuery] = useState<string>("");
  const [selectedMap, setSelectedMap] = useState<Record<string, SelectedDispatchItem>>({});
  const [multiResponsible, setMultiResponsible] = useState<string>(user?.full_name || "");
  const [comment, setComment] = useState<string>("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (activeMode !== "multi") return;
    if (!multiResponsible && user?.full_name) {
      setMultiResponsible(user.full_name);
    }

    const preset = (navState?.preselectedPassports || []).filter(
      (p) =>
        (p.status === "IN_STOCK" || p.status === "IN_PRODUCTION") &&
        Number(p.current_qty) > 0
    );
    if (preset.length > 0 && Object.keys(selectedMap).length === 0) {
      const preselected: Record<string, SelectedDispatchItem> = {};
      for (const p of preset) {
        preselected[p.id] = {
          passport: p,
          qty: formatDecimalInput(p.current_qty),
          state: p.current_state || "Охлажденное",
        };
      }
      setSelectedMap(preselected);
    }

    if (!fromStoreId && accessibleStores.length > 0) {
      const activeAccessible = accessibleStores.filter((s) => s.is_active);
      const preferredFrom =
        (preset[0]?.current_store_id &&
          activeAccessible.find((s) => s.id === preset[0].current_store_id)) ||
        (navState?.initialFromStoreId &&
          activeAccessible.find((s) => s.id === navState.initialFromStoreId)) ||
        (user?.store_id && activeAccessible.find((s) => s.id === user.store_id)) ||
        activeAccessible[0];
      if (preferredFrom) {
        setFromStoreId(preferredFrom.id);
      }
    }
  }, [activeMode, accessibleStores, user?.store_id, user?.full_name]);

  const multiTargetStores = useMemo(
    () => allDestinationStores.filter((s) => s.is_active && s.id !== fromStoreId),
    [allDestinationStores, fromStoreId]
  );

  const [expandedProducts, setExpandedProducts] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (activeMode !== "multi") return;
    if (toStoreId && !multiTargetStores.some((s) => s.id === toStoreId)) {
      setToStoreId("");
    }
  }, [activeMode, multiTargetStores, toStoreId]);

  const { data: activeBatches = [], isFetching: searching } = useQuery<PassportRead[]>({
    queryKey: ["passports", "search-active", fromStoreId, debouncedQuery],
    queryFn: () => {
      const params = new URLSearchParams({
        store_id: fromStoreId,
        limit: "50",
      });
      if (debouncedQuery) params.set("q", debouncedQuery);
      return apiRequest<PassportRead[]>(`/api/v1/passports/search-active?${params.toString()}`);
    },
    enabled: activeMode === "multi" && Boolean(fromStoreId),
  });

  const selectedItems = useMemo(() => Object.values(selectedMap), [selectedMap]);

  const groupedProductBatches = useMemo(() => {
    const byProd = new Map<
      string,
      {
        productId: string;
        productName: string;
        unitName: string;
        batches: PassportRead[];
        totalQty: number;
      }
    >();

    for (const p of activeBatches) {
      const pid = p.product_id || p.product_name;
      const existing = byProd.get(pid);
      const qtyVal = Number(p.current_qty || 0);
      if (existing) {
        existing.batches.push(p);
        existing.totalQty = Math.round((existing.totalQty + qtyVal) * 1000) / 1000;
      } else {
        byProd.set(pid, {
          productId: pid,
          productName: p.product_name,
          unitName: p.unit_name || "кг",
          batches: [p],
          totalQty: Math.round(qtyVal * 1000) / 1000,
        });
      }
    }

    const groups = Array.from(byProd.values()).map((g) => {
      const sorted = [...g.batches].sort((a, b) => {
        if (a.production_date !== b.production_date) {
          return a.production_date.localeCompare(b.production_date);
        }
        const tA = a.arrived_at_store_at || a.created_at || "";
        const tB = b.arrived_at_store_at || b.created_at || "";
        if (tA !== tB) return tA.localeCompare(tB);
        return a.passport_code.localeCompare(b.passport_code, "ru", { numeric: true });
      });
      const selectedCount = sorted.filter((b) => Boolean(selectedMap[b.id])).length;
      return {
        ...g,
        batches: sorted,
        selectedCount,
      };
    });

    return groups.sort((a, b) => a.productName.localeCompare(b.productName, "ru"));
  }, [activeBatches, selectedMap]);

  const toggleProductExpand = (productId: string) => {
    setExpandedProducts((prev) => ({
      ...prev,
      [productId]: !prev[productId],
    }));
  };

  const selectAllForProduct = (batches: PassportRead[]) => {
    setSelectedMap((prev) => {
      const next = { ...prev };
      const allSelected = batches.every((b) => Boolean(next[b.id]));
      if (allSelected) {
        for (const b of batches) delete next[b.id];
      } else {
        for (const b of batches) {
          if (!next[b.id]) {
            next[b.id] = {
              passport: b,
              qty: formatDecimalInput(b.current_qty),
              state: b.current_state || "Охлажденное",
            };
          }
        }
      }
      return next;
    });
  };

  const toggleSelectBatch = (p: PassportRead) => {
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (next[p.id]) {
        delete next[p.id];
      } else {
        next[p.id] = {
          passport: p,
          qty: formatDecimalInput(p.current_qty),
          state: p.current_state || "Охлажденное",
        };
      }
      return next;
    });
  };

  const selectAllVisible = () => {
    if (activeBatches.length === 0) return;
    setSelectedMap((prev) => {
      const next = { ...prev };
      for (const p of activeBatches) {
        if (!next[p.id]) {
          next[p.id] = {
            passport: p,
            qty: formatDecimalInput(p.current_qty),
            state: p.current_state || "Охлажденное",
          };
        }
      }
      return next;
    });
  };

  const updateSelectedItem = (
    passportId: string,
    patch: Partial<Pick<SelectedDispatchItem, "qty" | "state">>
  ) => {
    setSelectedMap((prev) => {
      const curr = prev[passportId];
      if (!curr) return prev;
      return {
        ...prev,
        [passportId]: { ...curr, ...patch },
      };
    });
  };

  const removeSelectedItem = (passportId: string) => {
    setSelectedMap((prev) => {
      const next = { ...prev };
      delete next[passportId];
      return next;
    });
  };

  const totalByUnit = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of selectedItems) {
      const u = item.passport.unit_name || "кг";
      const q = parseFloat(item.qty.replace(",", "."));
      const val = Number.isNaN(q) || q < 0 ? 0 : q;
      map[u] = Math.round(((map[u] || 0) + val) * 1000) / 1000;
    }
    return Object.entries(map).map(([u, total]) => formatQty(total, u));
  }, [selectedItems]);

  const multiItemsValid = useMemo(() => {
    if (selectedItems.length === 0) return false;
    return selectedItems.every(({ passport, qty, state }) => {
      const val = parseFloat(qty.replace(",", "."));
      const max = Number(passport.current_qty);
      if (Number.isNaN(val) || val <= 0 || val > max + 0.0001) return false;
      if (isPieceBatch(passport) && !Number.isInteger(val)) return false;
      if (!state.trim()) return false;
      return true;
    });
  }, [selectedItems]);

  const multiDispatchMutation = useMutation({
    mutationFn: async () => {
      if (!fromStoreId) throw new Error("Выберите склад отправления");
      if (!toStoreId) throw new Error("Выберите целевой склад назначения");
      if (selectedItems.length === 0) throw new Error("Выберите хотя бы одну партию");
      if (!multiItemsValid) throw new Error("Проверьте количество и состояние по всем позициям");
      if (!multiResponsible.trim()) throw new Error("Укажите ответственного (кто сдал)");

      return apiRequest<DispatchGroupResult>("/api/v1/passports/dispatch-group", {
        method: "POST",
        body: JSON.stringify({
          from_store_id: fromStoreId,
          to_store_id: toStoreId,
          storage_responsible: multiResponsible.trim(),
          comment: comment.trim() || null,
          items: selectedItems.map(({ passport, qty, state }) => ({
            passport_code: passport.passport_code,
            qty: Number(qty.replace(",", ".")),
            state: state.trim(),
          })),
        }),
      });
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setSuccessState({ kind: "multi", data: res });
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error ? err.message : "Ошибка при групповой отправке"
      );
    },
  });

  // =========================================================================
  // SINGLE BATCH DISPATCH / SPLIT STATE
  // =========================================================================
  const [singleTargetStoreId, setSingleTargetStoreId] = useState<string>("");
  const [singleQty, setSingleQty] = useState<string>("");
  const [singleState, setSingleState] = useState<string>("Охлажденное");
  const [singleResponsible, setSingleResponsible] = useState<string>(user?.full_name || "");
  const [singleNotes, setSingleNotes] = useState<string>("");

  const singleDestinations = useMemo(
    () =>
      allDestinationStores.filter(
        (s) => s.is_active && (!singlePassport || s.id !== singlePassport.current_store_id)
      ),
    [allDestinationStores, singlePassport]
  );

  useEffect(() => {
    if (activeMode !== "single" || !singlePassport) return;
    if (!singleQty) setSingleQty(formatDecimalInput(singlePassport.current_qty));
    setSingleState(singlePassport.current_state || "Охлажденное");
    if (!singleResponsible && user?.full_name) setSingleResponsible(user.full_name);
  }, [activeMode, singlePassport, user?.full_name]);

  const singleMaxQty = Number(singlePassport?.current_qty || 0);
  const singleNumQty = Number(singleQty.replace(",", ".") || 0);
  const singleIsPiece = singlePassport ? isPieceBatch(singlePassport) : false;
  const singleIsSplit = singleNumQty > 0 && singleNumQty < singleMaxQty;
  const singleRemainder = singleIsSplit ? Math.max(0, singleMaxQty - singleNumQty) : 0;

  const singleDispatchMutation = useMutation({
    mutationFn: async () => {
      if (!singlePassport) throw new Error("Партия не найдена");
      if (!singleTargetStoreId) throw new Error("Выберите целевой склад");
      if (singleNumQty <= 0 || singleNumQty > singleMaxQty + 0.0001) {
        throw new Error(`Укажите количество от 0 до ${formatQty(singleMaxQty, singlePassport.unit_name)}`);
      }
      if (singleIsPiece && !Number.isInteger(singleNumQty)) {
        throw new Error("Для штучного товара введите целое число");
      }
      if (!singleResponsible.trim()) throw new Error("Укажите ответственного (кто сдал)");

      return apiRequest<PassportDispatchResult>(`/api/v1/passports/${singlePassport.id}/dispatch`, {
        method: "POST",
        body: JSON.stringify({
          target_store_id: singleTargetStoreId,
          send_qty: singleNumQty,
          state_at_dispatch: singleState,
          storage_responsible: singleResponsible.trim(),
          notes: singleNotes.trim() || undefined,
        }),
      });
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setSuccessState({ kind: "single", data: res });
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error ? err.message : "Ошибка отправки партии"
      );
    },
  });

  // =========================================================================
  // PRODUCT BALANCE DISPATCH STATE
  // =========================================================================
  const [prodSourceState, setProdSourceState] = useState<string>("");
  const [prodIsExternal, setProdIsExternal] = useState<boolean>(false);
  const [prodTargetStoreId, setProdTargetStoreId] = useState<string>("");
  const [prodExternalClient, setProdExternalClient] = useState<string>("");
  const [prodSendQty, setProdSendQty] = useState<string>("");
  const [prodDispatchState, setProdDispatchState] = useState<string>("Охлажденное");
  const [prodResponsible, setProdResponsible] = useState<string>(user?.full_name || "");
  const [prodNotes, setProdNotes] = useState<string>("");

  const sourceStoreObj = useMemo(
    () =>
      accessibleStores.find((s) => s.id === paramStoreId) ||
      allDestinationStores.find((s) => s.id === paramStoreId) ||
      null,
    [accessibleStores, allDestinationStores, paramStoreId]
  );

  const activeProductBatches = useMemo(
    () =>
      productStorePassports.filter(
        (p) =>
          (p.status === "IN_STOCK" || p.status === "IN_PRODUCTION") &&
          Number(p.current_qty) > 0
      ),
    [productStorePassports]
  );

  const byStateMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of activeProductBatches) {
      const st = p.current_state || "Охлажденное";
      map[st] = Math.round(((map[st] || 0) + Number(p.current_qty || 0)) * 1000) / 1000;
    }
    return map;
  }, [activeProductBatches]);

  const availableSourceStates = Object.keys(byStateMap);
  const selectedProdAvailableQty = prodSourceState
    ? byStateMap[prodSourceState] || 0
    : activeProductBatches.reduce((sum, p) => sum + Number(p.current_qty || 0), 0);

  const prodDestinations = useMemo(
    () => allDestinationStores.filter((s) => s.is_active && s.id !== paramStoreId),
    [allDestinationStores, paramStoreId]
  );

  useEffect(() => {
    if (activeMode !== "product") return;
    if (!prodResponsible && user?.full_name) setProdResponsible(user.full_name);

    if (availableSourceStates.length > 0 && !prodSourceState) {
      setProdSourceState(availableSourceStates[0]);
      setProdDispatchState(availableSourceStates[0]);
    }
    if (sourceStoreObj?.store_type === "FGS_WAREHOUSE") {
      setProdIsExternal(true);
    }
  }, [activeMode, availableSourceStates, prodSourceState, sourceStoreObj, user?.full_name]);

  const prodUnitName = productObj?.base_unit?.name || activeProductBatches[0]?.unit_name || "кг";
  const prodIsPiece =
    productObj?.base_unit?.code === "pcs" || prodUnitName.trim().toLowerCase() === "шт";
  const prodNumQty = Number(prodSendQty.replace(",", ".") || 0);

  const productDispatchMutation = useMutation({
    mutationFn: async () => {
      if (!paramProductId || !paramStoreId) throw new Error("Не указан товар или склад");
      if (prodNumQty <= 0 || prodNumQty > selectedProdAvailableQty + 0.0001) {
        throw new Error(
          `Укажите количество от 0 до ${formatQty(selectedProdAvailableQty, prodUnitName)}`
        );
      }
      if (prodIsPiece && !Number.isInteger(prodNumQty)) {
        throw new Error("Для штучного товара введите целое число");
      }
      if (prodIsExternal && !prodExternalClient.trim()) {
        throw new Error("Укажите клиента или получателя отгрузки");
      }
      if (!prodIsExternal && !prodTargetStoreId) {
        throw new Error("Выберите целевой склад назначения");
      }
      if (!prodResponsible.trim()) {
        throw new Error("Укажите ответственного за отправку");
      }

      return apiRequest<DispatchByProductResult>("/api/v1/passports/dispatch-by-product", {
        method: "POST",
        body: JSON.stringify({
          product_id: paramProductId,
          source_store_id: paramStoreId,
          is_external_shipment: prodIsExternal,
          target_store_id: prodIsExternal ? null : prodTargetStoreId,
          to_location_name: prodIsExternal ? prodExternalClient.trim() : undefined,
          send_qty: prodNumQty,
          source_state: prodSourceState || undefined,
          state_at_dispatch: prodDispatchState,
          storage_responsible: prodResponsible.trim(),
          notes: prodNotes.trim() || undefined,
        }),
      });
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setSuccessState({ kind: "product", data: res });
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error ? err.message : "Ошибка отправки товара"
      );
    },
  });

  // =========================================================================
  // PRINT & RESET HANDLERS
  // =========================================================================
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
    if (printingSingle || printingAll || list.length === 0) return;
    setPrintingAll(true);
    try {
      await printPassportLabels(list);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Ошибка пакетной печати");
    } finally {
      setPrintingAll(false);
    }
  };

  const handleDispatchMore = () => {
    setSuccessState(null);
    setSelectedMap({});
    setSearchInput("");
    setDebouncedQuery("");
    setSingleQty("");
    setProdSendQty("");
    setComment("");
    setErrorMessage(null);
    if (activeMode !== "multi") {
      setSearchParams(new URLSearchParams(), { replace: true });
    }
  };

  // =========================================================================
  // SUCCESS SCREEN (Mandatory Batch Numbers & Split Lineage)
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
                  Партия № {dispatched.passport_code} отправлена →{" "}
                  {dispatched.pending_target_store_name || "Целевой склад"}
                </div>
              )}

              {res.split_occurred &&
                res.remaining_qty_in_parent !== null &&
                res.remaining_qty_in_parent !== undefined && (
                  <div className="text-xs font-semibold text-amber-800 pt-1">
                    Остаток на исходной партии № {parentCode}:{" "}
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
                <span className="text-slate-500">Маршрут:</span>
                <span className="font-semibold text-slate-800 text-right">
                  {dispatched.current_store_name} →{" "}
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

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleDispatchMore}
                  className="h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-sm sm:text-base flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  Отправить ещё
                </button>
                <button
                  type="button"
                  onClick={() => navigate("/terminal")}
                  className="h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-sm sm:text-base flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  В терминал
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (successState.kind === "product") {
      const res = successState.data;
      const dispatched = res.dispatched_passport;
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
                Списано по общему остатку товара со склада
              </p>
            </div>

            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-1.5">
              <div className="text-base sm:text-lg font-extrabold text-emerald-900">
                Новая: Партия № {dispatched.passport_code}
              </div>
              {dispatched.parent_passport_code && (
                <div className="text-xs font-semibold text-emerald-700">
                  Основная исходная партия: № {dispatched.parent_passport_code}
                </div>
              )}
              <div className="text-xs font-semibold text-slate-700">
                {formatQty(dispatched.current_qty, dispatched.unit_name)} •{" "}
                {dispatched.pending_target_store_name || "Клиенту / Покупателю"}
              </div>
            </div>

            {res.source_batches.length > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-left space-y-1.5">
                <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  Списанные партии ({res.source_batches.length}):
                </div>
                {res.source_batches.map((b) => (
                  <div
                    key={b.passport_id}
                    className="flex items-center justify-between text-xs py-1 border-b last:border-b-0 border-slate-200/70"
                  >
                    <span className="font-mono font-bold text-slate-800">
                      Партия № {b.passport_code}
                    </span>
                    <span className="text-slate-600 tabular-nums">
                      -{formatQty(b.taken_qty, dispatched.unit_name)} (ост.{" "}
                      {formatQty(b.remaining_qty, dispatched.unit_name)})
                    </span>
                  </div>
                ))}
              </div>
            )}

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

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleDispatchMore}
                  className="h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-sm sm:text-base flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  Отправить ещё
                </button>
                <button
                  type="button"
                  onClick={() => navigate("/terminal")}
                  className="h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-sm sm:text-base flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  В терминал
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    // MULTI / GROUP DISPATCH SUCCESS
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
                  {dg.from_store_name} → {dg.to_store_name}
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

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleDispatchMore}
                className="h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-sm sm:text-base flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                Отправить ещё
              </button>
              <button
                type="button"
                onClick={() => navigate("/terminal")}
                className="h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-sm sm:text-base flex items-center justify-center gap-1.5 cursor-pointer"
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
  // MODE 1 VIEW: SINGLE BATCH DISPATCH / SPLIT (?passportCode=...)
  // =========================================================================
  if (activeMode === "single") {
    return (
      <div className="max-w-2xl mx-auto space-y-4 pb-6">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="h-10 px-3 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold text-sm flex items-center gap-1.5 cursor-pointer self-start shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            Назад
          </button>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 flex items-center gap-2 leading-tight">
              <Send className="w-5 h-5 text-[#8B1D1D] shrink-0" />
              <span>Отправка партии № {paramPassportCode}</span>
            </h1>
          </div>
        </div>

        {loadingSingle ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
            <RotateCw className="w-6 h-6 animate-spin mx-auto mb-2 text-[#8B1D1D]" />
            Загрузка паспорта партии...
          </div>
        ) : !singlePassport ? (
          <div className="bg-white border border-red-200 rounded-2xl p-6 text-center space-y-3">
            <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
            <div className="font-bold text-slate-900">Партия № {paramPassportCode} не найдена</div>
            <button
              type="button"
              onClick={() => navigate("/terminal/dispatch", { replace: true })}
              className="h-11 px-5 rounded-xl bg-[#8B1D1D] text-white font-semibold text-sm cursor-pointer"
            >
              Перейти к групповой отправке
            </button>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setErrorMessage(null);
              singleDispatchMutation.mutate();
            }}
            className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-4 shadow-xs"
          >
            {errorMessage && (
              <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-3 rounded-xl text-sm flex items-start gap-2">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Priority Hint */}
            {singlePassport.priority_hint?.earlier_passport && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 flex items-start gap-2.5 text-xs sm:text-sm text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold">Есть более ранняя партия: </span>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(
                        `/terminal/dispatch?passportCode=${encodeURIComponent(
                          singlePassport.priority_hint!.earlier_passport!.passport_code
                        )}`
                      )
                    }
                    className="underline font-mono font-bold text-[#8B1D1D] cursor-pointer"
                  >
                    № {singlePassport.priority_hint.earlier_passport.passport_code}
                  </button>{" "}
                  (от{" "}
                  {formatProductionDate(
                    singlePassport.priority_hint.earlier_passport.production_date
                  )}
                  , ост.{" "}
                  {formatQty(
                    singlePassport.priority_hint.earlier_passport.current_qty,
                    singlePassport.unit_name
                  )}
                  ). Рекомендуется отправить её первой.
                </div>
              </div>
            )}

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-slate-900 text-sm truncate">
                  {singlePassport.product_name}
                </div>
                <div className="text-xs text-slate-500 truncate">
                  Склад: {singlePassport.current_store_name} • {singlePassport.current_state}
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-[10px] font-bold uppercase text-slate-400">Доступно</div>
                <div className="text-base font-extrabold text-[#8B1D1D] tabular-nums">
                  {formatQty(singleMaxQty, singlePassport.unit_name)}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-slate-400" />
                Куда отправить →
              </label>
              <select
                value={singleTargetStoreId}
                onChange={(e) => setSingleTargetStoreId(e.target.value)}
                required
                className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
              >
                <option value="">-- Выберите склад --</option>
                {singleDestinations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.code ? `(${s.code})` : ""}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <Scale className="w-3.5 h-3.5 text-slate-400" />
                  Сколько отправить ({singlePassport.unit_name})
                </label>
                <button
                  type="button"
                  onClick={() => setSingleQty(formatDecimalInput(singleMaxQty))}
                  className="text-xs font-bold text-[#8B1D1D] bg-red-50 px-2.5 py-1 rounded-lg border border-red-200 cursor-pointer"
                >
                  Весь остаток
                </button>
              </div>
              <div className="relative">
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
                  className="w-full h-11 px-3.5 pr-12 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
                />
                <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                  {singlePassport.unit_name}
                </span>
              </div>
            </div>

            {singleNumQty > 0 && singleNumQty <= singleMaxQty && (
              <div
                className={cn(
                  "rounded-xl px-3.5 py-2.5 border text-xs flex items-start gap-2",
                  singleIsSplit
                    ? "bg-amber-50 border-amber-200 text-amber-900"
                    : "bg-emerald-50 border-emerald-200 text-emerald-900"
                )}
              >
                <GitBranch className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  {singleIsSplit ? (
                    <>
                      <strong>Выделение дочерней партии:</strong> в путь уйдет новая партия на{" "}
                      <strong>{formatQty(singleNumQty, singlePassport.unit_name)}</strong>, на
                      исходной № {singlePassport.passport_code} останется{" "}
                      <strong>{formatQty(singleRemainder, singlePassport.unit_name)}</strong>.
                    </>
                  ) : (
                    <>
                      <strong>Полная отправка:</strong> партия № {singlePassport.passport_code}{" "}
                      целиком ({formatQty(singleNumQty, singlePassport.unit_name)}) перейдет в путь.
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  Состояние при отправке
                </label>
                <select
                  value={singleState}
                  onChange={(e) => setSingleState(e.target.value)}
                  className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                >
                  {STATE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                  {!STATE_OPTIONS.includes(singleState) && (
                    <option value={singleState}>{singleState}</option>
                  )}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-slate-400" />
                  Ответственный (кто сдал)
                </label>
                <ResponsibleSelect
                  value={singleResponsible}
                  onChange={setSingleResponsible}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Примечание (опционально)
              </label>
              <input
                type="text"
                value={singleNotes}
                onChange={(e) => setSingleNotes(e.target.value)}
                placeholder="Номер накладной, тара, комментарий..."
                className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm">
              <span className="text-slate-600 font-medium">Общий объём отправки:</span>
              <span className="font-mono font-extrabold text-[#8B1D1D]">
                {singleNumQty > 0 ? formatQty(singleNumQty, singlePassport.unit_name) : "0"}
              </span>
            </div>

            <div className="pt-2 flex flex-col-reverse sm:flex-row justify-end gap-2.5 border-t border-slate-100">
              <button
                type="button"
                onClick={() => navigate(-1)}
                className="h-12 px-5 rounded-xl bg-slate-100 text-slate-700 font-semibold text-base md:text-sm cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={singleDispatchMutation.isPending}
                className="h-12 px-6 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {singleDispatchMutation.isPending ? (
                  <>
                    <RotateCw className="w-5 h-5 animate-spin" />
                    Отправка...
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

  // =========================================================================
  // MODE 2 VIEW: DISPATCH BY PRODUCT STOCK (?productId=...&storeId=...)
  // =========================================================================
  if (activeMode === "product") {
    return (
      <div className="max-w-2xl mx-auto space-y-4 pb-6">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="h-10 px-3 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold text-sm flex items-center gap-1.5 cursor-pointer self-start shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            Назад
          </button>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 flex items-center gap-2 leading-tight">
              <Send className="w-5 h-5 text-[#8B1D1D] shrink-0" />
              <span>Отправка по остатку</span>
            </h1>
            {sourceStoreObj && (
              <p className="text-xs text-slate-500 mt-0.5 break-words">{sourceStoreObj.name}</p>
            )}
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setErrorMessage(null);
            productDispatchMutation.mutate();
          }}
          className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-4 shadow-xs"
        >
          {errorMessage && (
            <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-3 rounded-xl text-sm flex items-start gap-2">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="font-bold text-slate-900 text-sm truncate flex items-center gap-1.5">
                <Package className="w-4 h-4 text-[#8B1D1D] shrink-0" />
                {productObj?.name || "Загрузка товара..."}
              </div>
              <div className="text-xs font-mono text-slate-500 mt-0.5">
                {productObj?.barcode || ""}
              </div>
            </div>
            <div className="text-right shrink-0">
              <div className="text-[10px] font-bold uppercase text-slate-400">Доступно</div>
              <div className="text-base font-extrabold text-[#8B1D1D] tabular-nums">
                {formatQty(selectedProdAvailableQty, prodUnitName)}
              </div>
            </div>
          </div>

          {availableSourceStates.length > 1 && (
            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Какое состояние списывать
              </label>
              <div className="flex flex-wrap gap-2">
                {availableSourceStates.map((st) => {
                  const active = prodSourceState === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => {
                        setProdSourceState(st);
                        setProdDispatchState(st);
                      }}
                      className={cn(
                        "h-10 px-3 rounded-xl border text-xs font-bold cursor-pointer transition-colors",
                        active
                          ? "bg-[#8B1D1D] text-white border-[#8B1D1D]"
                          : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                      )}
                    >
                      {st} ({formatQty(byStateMap[st], prodUnitName)})
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex gap-2 p-1 bg-slate-100 rounded-xl border border-slate-200">
            <button
              type="button"
              onClick={() => setProdIsExternal(false)}
              className={cn(
                "flex-1 h-10 rounded-lg text-sm font-bold cursor-pointer transition-all",
                !prodIsExternal ? "bg-white text-slate-900 shadow-xs" : "text-slate-600"
              )}
            >
              На другой склад
            </button>
            <button
              type="button"
              onClick={() => setProdIsExternal(true)}
              className={cn(
                "flex-1 h-10 rounded-lg text-sm font-bold cursor-pointer transition-all",
                prodIsExternal ? "bg-white text-slate-900 shadow-xs" : "text-slate-600"
              )}
            >
              Клиенту / Отгрузка
            </button>
          </div>

          {prodIsExternal ? (
            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Клиент / Покупатель →
              </label>
              <input
                type="text"
                required
                value={prodExternalClient}
                onChange={(e) => setProdExternalClient(e.target.value)}
                placeholder="Название клиента или точка доставки..."
                className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
              />
            </div>
          ) : (
            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Куда отправить →
              </label>
              <select
                value={prodTargetStoreId}
                onChange={(e) => setProdTargetStoreId(e.target.value)}
                required
                className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
              >
                <option value="">-- Выберите склад --</option>
                {prodDestinations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.code ? `(${s.code})` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Сколько отправить ({prodUnitName})
              </label>
              <button
                type="button"
                onClick={() => setProdSendQty(formatDecimalInput(selectedProdAvailableQty))}
                className="text-xs font-bold text-[#8B1D1D] bg-red-50 px-2.5 py-1 rounded-lg border border-red-200 cursor-pointer"
              >
                Весь остаток
              </button>
            </div>
            <div className="relative">
              <input
                type="number"
                inputMode={prodIsPiece ? "numeric" : "decimal"}
                step={prodIsPiece ? "1" : "any"}
                min={prodIsPiece ? "1" : "0.001"}
                max={selectedProdAvailableQty}
                required
                value={prodSendQty}
                onKeyDown={prodIsPiece ? blockNonIntegerKeys : undefined}
                onChange={(e) => setProdSendQty(e.target.value)}
                className="w-full h-11 px-3.5 pr-12 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
              />
              <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                {prodUnitName}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Состояние при отправке
              </label>
              <select
                value={prodDispatchState}
                onChange={(e) => setProdDispatchState(e.target.value)}
                className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
              >
                {STATE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                Ответственный (кто сдал)
              </label>
              <ResponsibleSelect
                value={prodResponsible}
                onChange={setProdResponsible}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
              Примечание (опционально)
            </label>
            <input
              type="text"
              value={prodNotes}
              onChange={(e) => setProdNotes(e.target.value)}
              placeholder="Накладная, комментарии..."
              className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm">
            <span className="text-slate-600 font-medium">Общий объём отправки:</span>
            <span className="font-mono font-extrabold text-[#8B1D1D]">
              {prodNumQty > 0 ? formatQty(prodNumQty, prodUnitName) : "0"}
            </span>
          </div>

          <div className="pt-2 flex flex-col-reverse sm:flex-row justify-end gap-2.5 border-t border-slate-100">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="h-12 px-5 rounded-xl bg-slate-100 text-slate-700 font-semibold text-base md:text-sm cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={productDispatchMutation.isPending}
              className="h-12 px-6 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {productDispatchMutation.isPending ? (
                <>
                  <RotateCw className="w-5 h-5 animate-spin" />
                  Отправка...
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
      </div>
    );
  }

  // =========================================================================
  // MODE 3 VIEW: MULTI-ITEM / GROUP DISPATCH WITH LIVE SIMILAR-BATCH SEARCH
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
            <Layers className="w-5 h-5 text-[#8B1D1D] shrink-0" />
            <span>Отправка со склада</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5 break-words">
            Поиск похожих партий (1.1 → 1.1, 1.1.1, 1.1.2) и отправка группой
          </p>
        </div>
      </div>

      {errorMessage && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-3 rounded-xl text-sm flex items-start gap-2">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Route Selectors */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-slate-400" />
              Откуда отправляем
            </label>
            <select
              value={fromStoreId}
              onChange={(e) => {
                setFromStoreId(e.target.value);
                setSelectedMap({});
                setExpandedProducts({});
                if (toStoreId === e.target.value) setToStoreId("");
              }}
              className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
            >
              {accessibleStores
                .filter((s) => s.is_active)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.code ? `(${s.code})` : ""}
                  </option>
                ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
              <Send className="w-3.5 h-3.5 text-slate-400" />
              Куда (целевой склад) →
            </label>
            <select
              value={toStoreId}
              onChange={(e) => setToStoreId(e.target.value)}
              className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
            >
              <option value="">-- Выберите склад --</option>
              {multiTargetStores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.code ? `(${s.code})` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Live Search Box & Candidate Batches */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
            <Search className="w-3.5 h-3.5 text-[#8B1D1D]" />
            Найти партии (живой поиск похожих)
          </span>
          {activeBatches.length > 0 && (
            <button
              type="button"
              onClick={selectAllVisible}
              className="h-8 px-3 rounded-lg bg-[#8B1D1D]/10 hover:bg-[#8B1D1D]/15 text-[#8B1D1D] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <CheckSquare className="w-3.5 h-3.5" />
              Выбрать все ({activeBatches.length})
            </button>
          )}
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Номер партии (напр. 1.1), товар или штрихкод..."
            className="w-full h-11 pl-10 pr-10 bg-slate-50 border border-slate-300 rounded-xl text-base md:text-sm text-slate-900 focus:outline-none focus:bg-white focus:border-[#8B1D1D]"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="border border-slate-200 rounded-xl divide-y divide-slate-200 max-h-96 overflow-y-auto bg-white">
          {searching ? (
            <div className="p-6 text-center text-xs text-slate-500">
              <RotateCw className="w-4 h-4 animate-spin inline-block mr-1.5 text-[#8B1D1D]" />
              Поиск доступных партий...
            </div>
          ) : groupedProductBatches.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              {debouncedQuery
                ? `По запросу «${debouncedQuery}» на выбранном складе нет доступных партий`
                : "На выбранном складе пока нет доступных партий для отправки"}
            </div>
          ) : (
            groupedProductBatches.map((group) => {
              const isExpanded =
                Boolean(debouncedQuery) || Boolean(expandedProducts[group.productId]);
              const allGroupSelected = group.batches.every((b) => Boolean(selectedMap[b.id]));

              return (
                <div key={group.productId} className="bg-white">
                  {/* Product Group Header */}
                  <div
                    onClick={() => toggleProductExpand(group.productId)}
                    className="p-3 sm:px-3.5 flex items-center justify-between gap-2.5 hover:bg-slate-50/90 transition-colors cursor-pointer select-none"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div className="w-7 h-7 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4" />
                        ) : (
                          <ChevronRight className="w-4 h-4" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-slate-900 truncate">
                            {group.productName}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600">
                            {group.batches.length} парт.
                          </span>
                          {group.selectedCount > 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#8B1D1D] text-white">
                              Выбрано: {group.selectedCount}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-xs sm:text-sm font-mono font-extrabold text-[#8B1D1D]">
                        {formatQty(group.totalQty, group.unitName)}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          selectAllForProduct(group.batches);
                        }}
                        className="h-7 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold cursor-pointer"
                      >
                        {allGroupSelected ? "Снять" : "Все"}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Batches List (sorted earliest-first with date & time) */}
                  {isExpanded && (
                    <div className="border-t border-slate-100 divide-y divide-slate-100 bg-slate-50/40">
                      {group.batches.map((p, idx) => {
                        const isSelected = Boolean(selectedMap[p.id]);
                        const showEarliest =
                          p.is_recommended_first || (group.batches.length > 1 && idx === 0);
                        const batchTimestamp = p.arrived_at_store_at || p.created_at;

                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => toggleSelectBatch(p)}
                            className={cn(
                              "w-full py-2.5 px-3 sm:pl-12 sm:pr-4 text-left flex items-center gap-3 transition-colors cursor-pointer",
                              isSelected ? "bg-[#8B1D1D]/5" : "hover:bg-slate-100/70"
                            )}
                          >
                            <div
                              className={cn(
                                "w-6 h-6 rounded-md border flex items-center justify-center shrink-0 transition-colors",
                                isSelected
                                  ? "bg-[#8B1D1D] border-[#8B1D1D] text-white"
                                  : "bg-white border-slate-300"
                              )}
                            >
                              {isSelected && <Check className="w-4 h-4 stroke-[2.5]" />}
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono font-bold text-sm text-slate-900">
                                  № {p.passport_code}
                                </span>
                                {showEarliest && (
                                  <span className="inline-flex items-center gap-0.5 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                                    <Sparkles className="w-2.5 h-2.5" />
                                    Отправить первым
                                  </span>
                                )}
                                {p.parent_passport_code && (
                                  <span className="text-[11px] text-slate-500">
                                    из № {p.parent_passport_code}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 mt-0.5">
                                <span className="inline-flex items-center gap-1 font-mono text-slate-700">
                                  <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                                  {formatDushanbeDateTime(batchTimestamp)}
                                </span>
                                <span>Выработка: {formatProductionDate(p.production_date)}</span>
                              </div>
                            </div>

                            <div className="text-right shrink-0">
                              <div className="text-sm font-extrabold text-[#8B1D1D] tabular-nums">
                                {formatQty(p.current_qty, p.unit_name)}
                              </div>
                              <div className="text-[11px] text-slate-500">{p.current_state}</div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Selected Items Cart */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
            Выбрано к отправке: {selectedItems.length}
          </span>
          {selectedItems.length > 0 && (
            <span className="text-xs font-bold text-[#8B1D1D]">
              {totalByUnit.join(" + ")}
            </span>
          )}
        </div>

        {selectedItems.length === 0 ? (
          <div className="bg-slate-50 border border-dashed border-slate-300 rounded-xl p-5 text-center text-xs text-slate-500">
            Отметьте нужные партии в списке выше, чтобы сформировать отправку
          </div>
        ) : (
          <div className="space-y-3">
            {selectedItems.map(({ passport, qty, state }) => {
              const max = Number(passport.current_qty);
              const isPiece = isPieceBatch(passport);
              const val = parseFloat(qty.replace(",", "."));
              const rowErr =
                Number.isNaN(val) || val <= 0
                  ? "Количество > 0"
                  : val > max + 0.0001
                    ? `Макс. ${formatQty(max, passport.unit_name)}`
                    : isPiece && !Number.isInteger(val)
                      ? "Только целое"
                      : null;

              const stateChoices = STATE_OPTIONS.includes(state)
                ? STATE_OPTIONS
                : [state, ...STATE_OPTIONS];

              return (
                <div
                  key={passport.id}
                  className={cn(
                    "rounded-xl border p-3.5 space-y-2.5",
                    rowErr ? "border-red-300 bg-red-50/40" : "border-slate-200 bg-slate-50/50"
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-bold text-slate-900 text-sm">
                          Партия № {passport.passport_code}
                        </span>
                        <span className="text-xs text-slate-500">
                          (ост. {formatQty(max, passport.unit_name)})
                        </span>
                      </div>
                      <div className="text-xs font-medium text-slate-700 truncate mt-0.5">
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

                    <button
                      type="button"
                      onClick={() => removeSelectedItem(passport.id)}
                      className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer shrink-0"
                      title="Убрать из отправки"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                        <span>Сколько ({passport.unit_name})</span>
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedItem(passport.id, { qty: formatDecimalInput(max) })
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
                        onChange={(e) => updateSelectedItem(passport.id, { qty: e.target.value })}
                        className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-500 block">
                        Состояние при отправке
                      </label>
                      <select
                        value={state}
                        onChange={(e) => updateSelectedItem(passport.id, { state: e.target.value })}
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

                  {rowErr && <div className="text-xs font-semibold text-red-600">{rowErr}</div>}
                </div>
              );
            })}
          </div>
        )}

        {/* Responsible & Comment */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
          <div className="space-y-1">
            <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
              <User className="w-3.5 h-3.5 text-slate-400" />
              Ответственный (кто сдал)
            </label>
            <ResponsibleSelect
              value={multiResponsible}
              onChange={setMultiResponsible}
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
              Комментарий к отправке
            </label>
            <input
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Накладная, рейс, примечание..."
              className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm">
          <span className="text-slate-600 font-medium">
            Общий объём отправки ({selectedItems.length} поз.):
          </span>
          <span className="font-mono font-extrabold text-[#8B1D1D]">
            {totalByUnit.length > 0 ? totalByUnit.join(" + ") : "0"}
          </span>
        </div>

        <button
          type="button"
          disabled={
            multiDispatchMutation.isPending ||
            !multiItemsValid ||
            !toStoreId ||
            !multiResponsible.trim()
          }
          onClick={() => {
            setErrorMessage(null);
            multiDispatchMutation.mutate();
          }}
          className="w-full h-12 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
        >
          {multiDispatchMutation.isPending ? (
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
    </div>
  );
}
