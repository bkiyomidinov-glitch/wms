import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  Eye,
  MapPin,
  Package,
  Plus,
  Printer,
  RotateCw,
  Search,
  ShieldCheck,
  Trash2,
  Truck,
  User,
  X,
} from "lucide-react";
import { ResponsibleSelect } from "@/components/common/ResponsibleSelect";
import { ProductConfiguredAttributesFields } from "@/components/dynamic/ProductConfiguredAttributesFields";
import { apiRequest, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { printPassportLabel, printPassportLabels } from "@/lib/printPassportLabel";
import {
  blockNonIntegerKeys,
  cn,
  formatDecimalInput,
  formatProductionDate,
  formatQty,
} from "@/lib/utils";
import type {
  AcceptReceiptBatchResult,
  BatchNumberCheckResult,
  InitialReceiptBatchResult,
  PassportRead,
  Product,
  Store,
  Supplier,
} from "@/types/api";

const STATE_OPTIONS = [
  "Охлажденное",
  "Заморозка",
  "Свежее",
  "Копченое",
  "Сухое",
];

function isPieceProduct(p: Product): boolean {
  return (
    p.base_unit?.code === "pcs" ||
    (p.base_unit?.name || "").trim().toLowerCase() === "шт"
  );
}

function isPieceBatch(p: { unit_name?: string | null }): boolean {
  return (p.unit_name || "").trim().toLowerCase() === "шт";
}

interface SelectedDirectItem {
  product: Product;
  qty: string;
  state: string;
  customAttrs: Record<string, unknown>;
}

interface SelectedPendingItem {
  passport: PassportRead;
  actualQty: string;
  state: string;
  customAttrs: Record<string, unknown>;
}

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

  // Direct receipt mode states (multi-select)
  const [productSearch, setProductSearch] = useState<string>("");
  const [selectedProductsMap, setSelectedProductsMap] = useState<
    Record<string, SelectedDirectItem>
  >({});
  const batchInputRef = useRef<HTMLInputElement>(null);
  const [batchNumber, setBatchNumber] = useState<string>("");
  const [productionDate, setProductionDate] = useState<string>(
    new Date().toISOString().slice(0, 10)
  );
  const [fromLocation, setFromLocation] = useState<string>("");

  // Accept incoming mode states (multi-select)
  const [pendingSearch, setPendingSearch] = useState<string>("");
  const [selectedPendingMap, setSelectedPendingMap] = useState<
    Record<string, SelectedPendingItem>
  >({});

  // Shared metadata
  const [storageResponsible, setStorageResponsible] = useState<string>(
    user?.full_name || ""
  );
  const [notes, setNotes] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [checkingBatch, setCheckingBatch] = useState<boolean>(false);
  const [duplicateWarning, setDuplicateWarning] =
    useState<BatchNumberCheckResult | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [printingAll, setPrintingAll] = useState(false);

  const [successResult, setSuccessResult] = useState<{
    passports: PassportRead[];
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
      if (explicitPassport.pending_target_store_id) {
        setStoreId(explicitPassport.pending_target_store_id);
      }
      setSelectedPendingMap({
        [explicitPassport.id]: {
          passport: explicitPassport,
          actualQty: formatDecimalInput(explicitPassport.current_qty),
          state: explicitPassport.current_state || "Охлажденное",
          customAttrs: {},
        },
      });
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
    if (
      initialProductId &&
      products.length > 0 &&
      !initialPassportId &&
      Object.keys(selectedProductsMap).length === 0
    ) {
      const targetProd = products.find((p) => p.id === initialProductId && p.is_active);
      if (targetProd) {
        setSelectedProductsMap({
          [targetProd.id]: {
            product: targetProd,
            qty: "",
            state: "Охлажденное",
            customAttrs: {},
          },
        });
      }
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
    fromLocation,
    storageResponsible,
    selectedProductsMap,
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
    if (initialProductId && storePendingList.length > 0) {
      const match = storePendingList.filter((p) => p.product_id === initialProductId);
      if (match.length > 0) {
        setMode("accept");
        setSelectedPendingMap((prev) => {
          if (Object.keys(prev).length > 0) return prev;
          const next: Record<string, SelectedPendingItem> = {};
          for (const p of match) {
            next[p.id] = {
              passport: p,
              actualQty: formatDecimalInput(p.current_qty),
              state: p.current_state || "Охлажденное",
              customAttrs: {},
            };
          }
          return next;
        });
      }
    }
  }, [storeId, initialProductId, initialPassportId, storePendingList]);

  const activeProducts = useMemo(() => products.filter((p) => p.is_active), [products]);
  const productsById = useMemo(
    () => Object.fromEntries(products.map((p) => [p.id, p])),
    [products]
  );

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return activeProducts;
    return activeProducts.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q) ||
        (p.sku && p.sku.toLowerCase().includes(q))
    );
  }, [activeProducts, productSearch]);

  const selectedDirectItems = useMemo(
    () => Object.values(selectedProductsMap),
    [selectedProductsMap]
  );
  const selectedPendingItems = useMemo(
    () => Object.values(selectedPendingMap),
    [selectedPendingMap]
  );

  const selectedStore = stores.find((s) => s.id === storeId) || null;

  // Toggle helpers for Direct Receipt
  const toggleProduct = (p: Product) => {
    setSelectedProductsMap((prev) => {
      const next = { ...prev };
      if (next[p.id]) {
        delete next[p.id];
      } else {
        next[p.id] = {
          product: p,
          qty: "",
          state: "Охлажденное",
          customAttrs: {},
        };
      }
      return next;
    });
  };

  const allVisibleProductsSelected =
    filteredProducts.length > 0 &&
    filteredProducts.every((p) => Boolean(selectedProductsMap[p.id]));

  const toggleAllVisibleProducts = () => {
    if (filteredProducts.length === 0) return;
    setSelectedProductsMap((prev) => {
      const next = { ...prev };
      if (allVisibleProductsSelected) {
        for (const p of filteredProducts) {
          delete next[p.id];
        }
      } else {
        for (const p of filteredProducts) {
          if (!next[p.id]) {
            next[p.id] = {
              product: p,
              qty: "",
              state: "Охлажденное",
              customAttrs: {},
            };
          }
        }
      }
      return next;
    });
  };

  const updateDirectItem = (
    prodId: string,
    patch: Partial<Pick<SelectedDirectItem, "qty" | "state">>
  ) => {
    setSelectedProductsMap((prev) => {
      const curr = prev[prodId];
      if (!curr) return prev;
      return {
        ...prev,
        [prodId]: { ...curr, ...patch },
      };
    });
  };

  const updateDirectAttr = (prodId: string, key: string, val: unknown) => {
    setSelectedProductsMap((prev) => {
      const curr = prev[prodId];
      if (!curr) return prev;
      return {
        ...prev,
        [prodId]: {
          ...curr,
          customAttrs: { ...curr.customAttrs, [key]: val },
        },
      };
    });
  };

  const removeDirectItem = (prodId: string) => {
    setSelectedProductsMap((prev) => {
      const next = { ...prev };
      delete next[prodId];
      return next;
    });
  };

  // Toggle helpers for Accept Incoming
  const togglePending = (p: PassportRead) => {
    setSelectedPendingMap((prev) => {
      const next = { ...prev };
      if (next[p.id]) {
        delete next[p.id];
      } else {
        next[p.id] = {
          passport: p,
          actualQty: formatDecimalInput(p.current_qty),
          state: p.current_state || "Охлажденное",
          customAttrs: {},
        };
      }
      return next;
    });
  };

  const allVisiblePendingSelected =
    filteredPendingList.length > 0 &&
    filteredPendingList.every((p) => Boolean(selectedPendingMap[p.id]));

  const toggleAllVisiblePending = () => {
    if (filteredPendingList.length === 0) return;
    setSelectedPendingMap((prev) => {
      const next = { ...prev };
      if (allVisiblePendingSelected) {
        for (const p of filteredPendingList) {
          delete next[p.id];
        }
      } else {
        for (const p of filteredPendingList) {
          if (!next[p.id]) {
            next[p.id] = {
              passport: p,
              actualQty: formatDecimalInput(p.current_qty),
              state: p.current_state || "Охлажденное",
              customAttrs: {},
            };
          }
        }
      }
      return next;
    });
  };

  const updatePendingItem = (
    passportId: string,
    patch: Partial<Pick<SelectedPendingItem, "actualQty" | "state">>
  ) => {
    setSelectedPendingMap((prev) => {
      const curr = prev[passportId];
      if (!curr) return prev;
      return {
        ...prev,
        [passportId]: { ...curr, ...patch },
      };
    });
  };

  const removePendingItem = (passportId: string) => {
    setSelectedPendingMap((prev) => {
      const next = { ...prev };
      delete next[passportId];
      return next;
    });
  };

  // Unit summary totals
  const directTotalByUnit = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of selectedDirectItems) {
      const u = item.product.base_unit?.name || "кг";
      const val = parseFloat(item.qty.replace(",", "."));
      const safeVal = Number.isNaN(val) || val < 0 ? 0 : val;
      map[u] = Math.round(((map[u] || 0) + safeVal) * 1000) / 1000;
    }
    return Object.entries(map).map(([u, total]) => formatQty(total, u));
  }, [selectedDirectItems]);

  const pendingTotalByUnit = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of selectedPendingItems) {
      const u = item.passport.unit_name || "кг";
      const val = parseFloat(item.actualQty.replace(",", "."));
      const safeVal = Number.isNaN(val) || val < 0 ? 0 : val;
      map[u] = Math.round(((map[u] || 0) + safeVal) * 1000) / 1000;
    }
    return Object.entries(map).map(([u, total]) => formatQty(total, u));
  }, [selectedPendingItems]);

  const directItemsValid = useMemo(() => {
    if (selectedDirectItems.length === 0) return false;
    return selectedDirectItems.every(({ product, qty, state, customAttrs }) => {
      const val = parseFloat(qty.replace(",", "."));
      if (Number.isNaN(val) || val <= 0) return false;
      if (isPieceProduct(product) && !Number.isInteger(val)) return false;
      if (!state.trim()) return false;
      if (product.configured_attributes) {
        const reqAttrs = product.configured_attributes.filter(
          (a) => (a.applies_to === "INBOUND" || a.applies_to === "BOTH") && a.is_required
        );
        for (const attr of reqAttrs) {
          const attrVal = customAttrs[attr.key];
          if (attrVal === undefined || attrVal === null || String(attrVal).trim() === "") {
            return false;
          }
        }
      }
      return true;
    });
  }, [selectedDirectItems]);

  const pendingItemsValid = useMemo(() => {
    if (selectedPendingItems.length === 0) return false;
    return selectedPendingItems.every(({ passport, actualQty, state }) => {
      const val = parseFloat(actualQty.replace(",", "."));
      if (Number.isNaN(val) || val <= 0) return false;
      if (isPieceBatch(passport) && !Number.isInteger(val)) return false;
      return Boolean(state.trim());
    });
  }, [selectedPendingItems]);

  const acceptSourceSummary = useMemo(() => {
    if (selectedPendingItems.length === 0) {
      return "Выберите входящие партии ниже";
    }
    const names = Array.from(
      new Set(
        selectedPendingItems
          .map((item) => item.passport.current_store_name)
          .filter(Boolean)
      )
    );
    if (names.length === 0) return "Другой склад компании";
    if (names.length === 1) return names[0];
    return `Несколько складов (${names.length}): ${names.join(", ")}`;
  }, [selectedPendingItems]);

  const directMutation = useMutation({
    mutationFn: async () => {
      if (!storeId) throw new Error("Выберите склад приемки");
      if (selectedDirectItems.length === 0) throw new Error("Выберите хотя бы один товар");
      if (!batchNumber.trim()) throw new Error("Укажите номер партии");
      if (!productionDate) throw new Error("Укажите дату выработки");
      if (!fromLocation.trim()) throw new Error("Выберите поставщика / источник");
      if (!storageResponsible.trim()) throw new Error("Укажите ответственного за хранение");

      const defaultProductType =
        selectedStore?.store_type === "FGS_WAREHOUSE" ? "Г.П." : "Сырье пром.";

      const items = selectedDirectItems.map(({ product, qty, state, customAttrs }) => {
        const val = parseFloat(qty.replace(",", "."));
        if (Number.isNaN(val) || val <= 0) {
          throw new Error(`Укажите количество больше 0 для «${product.name}»`);
        }
        if (isPieceProduct(product) && !Number.isInteger(val)) {
          throw new Error(`Для штучного товара «${product.name}» введите целое число`);
        }
        if (product.configured_attributes) {
          const reqAttrs = product.configured_attributes.filter(
            (a) => (a.applies_to === "INBOUND" || a.applies_to === "BOTH") && a.is_required
          );
          for (const attr of reqAttrs) {
            const attrVal = customAttrs[attr.key];
            if (attrVal === undefined || attrVal === null || String(attrVal).trim() === "") {
              throw new Error(
                `Заполните обязательное поле «${attr.label}» для «${product.name}»`
              );
            }
          }
        }
        return {
          product_id: product.id,
          qty: val,
          state,
          product_type: defaultProductType,
          custom_attributes: customAttrs,
        };
      });

      return apiRequest<InitialReceiptBatchResult>("/api/v1/passports/initial-receipt-batch", {
        method: "POST",
        body: JSON.stringify({
          store_id: storeId,
          from_location_name: fromLocation.trim(),
          batch_number: batchNumber.trim(),
          production_date: productionDate,
          storage_responsible: storageResponsible.trim(),
          notes: notes.trim() || undefined,
          items,
        }),
      });
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setSuccessResult({ passports: data.received_passports, mode: "direct" });
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error ? err.message : "Ошибка приемки"
      );
    },
  });

  const acceptMutation = useMutation({
    mutationFn: async () => {
      if (selectedPendingItems.length === 0) {
        throw new Error("Выберите хотя бы одну входящую партию");
      }
      if (!storageResponsible.trim()) throw new Error("Укажите ответственного за хранение");

      const items = selectedPendingItems.map(({ passport, actualQty, state, customAttrs }) => {
        const val = parseFloat(actualQty.replace(",", "."));
        if (Number.isNaN(val) || val <= 0) {
          throw new Error(
            `Укажите фактическое количество больше 0 для партии № ${passport.passport_code}`
          );
        }
        if (isPieceBatch(passport) && !Number.isInteger(val)) {
          throw new Error(
            `Для штучного товара «${passport.product_name}» введите целое число`
          );
        }
        return {
          passport_id: passport.id,
          actual_qty_at_receipt: val,
          state_at_receipt: state,
          custom_attributes: customAttrs,
        };
      });

      return apiRequest<AcceptReceiptBatchResult>("/api/v1/passports/accept-receipt-batch", {
        method: "POST",
        body: JSON.stringify({
          storage_responsible: storageResponsible.trim(),
          notes: notes.trim() || undefined,
          items,
        }),
      });
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setSuccessResult({ passports: data.accepted_passports, mode: "accept" });
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Ошибка подтверждения приемки"
      );
    },
  });

  const isBusy = directMutation.isPending || acceptMutation.isPending || checkingBatch;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (mode === "accept") {
      acceptMutation.mutate();
      return;
    }

    const cleanBatch = batchNumber.trim();
    if (!storeId) {
      setErrorMessage("Выберите склад приемки");
      return;
    }
    if (!fromLocation.trim()) {
      setErrorMessage("Выберите поставщика / источник");
      return;
    }
    if (selectedDirectItems.length === 0) {
      setErrorMessage("Выберите хотя бы один товар");
      return;
    }
    if (!directItemsValid) {
      setErrorMessage("Проверьте количество, состояние и обязательные поля по выбранным товарам");
      return;
    }
    if (!cleanBatch) {
      setErrorMessage("Укажите номер накладной / партии");
      batchInputRef.current?.focus();
      return;
    }
    if (!productionDate) {
      setErrorMessage("Укажите дату выработки");
      return;
    }
    if (!storageResponsible.trim()) {
      setErrorMessage("Укажите ответственного за хранение");
      return;
    }

    try {
      setCheckingBatch(true);
      const check = await apiRequest<BatchNumberCheckResult>(
        `/api/v1/passports/check-batch-number?batch_number=${encodeURIComponent(cleanBatch)}`
      );
      if (check.exists) {
        setDuplicateWarning(check);
        return;
      }
      directMutation.mutate();
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Не удалось проверить номер накладной"
      );
    } finally {
      setCheckingBatch(false);
    }
  };

  const handlePrintOne = async (p: PassportRead) => {
    if (printingId || printingAll) return;
    setPrintingId(p.id);
    try {
      await printPassportLabel(p);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Ошибка печати этикетки");
    } finally {
      setPrintingId(null);
    }
  };

  const handlePrintAll = async (list: PassportRead[]) => {
    if (printingAll || printingId || list.length === 0) return;
    setPrintingAll(true);
    try {
      await printPassportLabels(list);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Ошибка печати этикеток");
    } finally {
      setPrintingAll(false);
    }
  };

  const handleReceiveMore = () => {
    setSuccessResult(null);
    setSelectedProductsMap({});
    setSelectedPendingMap({});
    setBatchNumber("");
    setDuplicateWarning(null);
    setNotes("");
    setErrorMessage(null);
    if (initialPassportId) {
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
  // SUCCESS SCREEN (1 or N Created / Accepted Passports)
  // =========================================================================
  if (successResult) {
    const list = successResult.passports;
    const single = list.length === 1 ? list[0] : null;

    return (
      <div className="max-w-lg mx-auto py-4 sm:py-6 space-y-5">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
          <div className="text-center space-y-2">
            <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-9 h-9" />
            </div>

            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
              {list.length > 1
                ? `Успешно принято позиций: ${list.length}`
                : "Товар успешно принят"}
            </h1>
            <p className="text-sm text-slate-500">
              {successResult.mode === "accept"
                ? "Входящие партии приняты на баланс склада"
                : "Первичный приход оформлен, сформированы паспорта партий"}
            </p>
          </div>

          {single ? (
            <>
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-1.5 text-center">
                {single.parent_passport_code ? (
                  <div className="flex flex-wrap items-center justify-center gap-2 text-sm sm:text-base font-bold text-slate-900">
                    <span className="text-slate-600">
                      Было: Партия № {single.parent_passport_code}
                    </span>
                    <ArrowRight className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span className="text-emerald-800">
                      Новая: Партия № {single.passport_code}
                    </span>
                  </div>
                ) : (
                  <div className="text-base sm:text-lg font-extrabold text-emerald-900">
                    Присвоен номер: Партия № {single.passport_code}
                  </div>
                )}
                <div className="text-xs font-mono text-emerald-700">
                  QR: {single.qr_payload}
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-left space-y-2 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-slate-500">Товар:</span>
                  <span className="font-bold text-slate-900 text-right">
                    {single.product_name}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Принято:</span>
                  <span className="font-bold text-emerald-700 tabular-nums">
                    {formatQty(single.current_qty, single.unit_name)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Склад:</span>
                  <span className="font-semibold text-slate-800 text-right">
                    {single.current_store_name}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Состояние:</span>
                  <span className="font-semibold text-slate-800">{single.current_state}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Ответственный:</span>
                  <span className="font-medium text-slate-700 text-right">
                    {single.current_storage_responsible}
                  </span>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-0.5">
              {list.map((p) => (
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
                          (была № {p.parent_passport_code})
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-medium text-slate-700 truncate mt-0.5">
                      {p.product_name}
                    </div>
                    <div className="text-xs font-bold text-emerald-700 mt-0.5">
                      {formatQty(p.current_qty, p.unit_name)} • {p.current_state}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={printingId === p.id}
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
          )}

          <div className="space-y-2.5 pt-1">
            {single ? (
              <>
                <button
                  type="button"
                  disabled={printingId === single.id}
                  onClick={() => handlePrintOne(single)}
                  className="w-full h-12 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  {printingId === single.id ? (
                    <RotateCw className="w-5 h-5 animate-spin" />
                  ) : (
                    <Printer className="w-5 h-5" />
                  )}
                  Печать этикетки
                </button>

                <button
                  type="button"
                  onClick={() =>
                    navigate(`/passports/${encodeURIComponent(single.passport_code)}`)
                  }
                  className="w-full h-12 rounded-xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-semibold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Eye className="w-5 h-5" />
                  Открыть паспорт
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={printingAll}
                onClick={() => handlePrintAll(list)}
                className="w-full h-12 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
              >
                {printingAll ? (
                  <RotateCw className="w-5 h-5 animate-spin" />
                ) : (
                  <Printer className="w-5 h-5" />
                )}
                Печать всех этикеток ({list.length})
              </button>
            )}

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

  const activeSelectionCount =
    mode === "accept" ? selectedPendingItems.length : selectedDirectItems.length;
  const activeTotalByUnit =
    mode === "accept" ? pendingTotalByUnit : directTotalByUnit;

  // =========================================================================
  // LOGICAL 3-BLOCK FULL-SCREEN FORM (Route -> Multi-Select Picker -> Cart)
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
            <span>Принять товар / партии</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5 break-words">
            Выберите откуда и куда принимаете, отметьте одну или несколько позиций
          </p>
        </div>
      </div>

      {/* Mode Switcher when incoming pending items exist */}
      {(effectiveInTransit.length > 0 || (explicitPassport && explicitPassport.status === "IN_TRANSIT")) && (
        <div className="flex gap-2 p-1 bg-slate-100 border border-slate-200 rounded-xl">
          <button
            type="button"
            onClick={() => {
              setMode("accept");
              setErrorMessage(null);
            }}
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
            onClick={() => {
              setMode("direct");
              setErrorMessage(null);
            }}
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
                <div className="min-h-11 px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-base md:text-sm font-semibold text-slate-800 flex items-center">
                  <span className="truncate">{acceptSourceSummary}</span>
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
                onChange={(e) => {
                  setStoreId(e.target.value);
                  if (mode === "accept") {
                    setSelectedPendingMap({});
                  }
                }}
                disabled={Boolean(initialPassportId && mode === "accept")}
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

        {/* BLOCK 2: SEARCH & MULTI-SELECT PICKER */}
        {mode === "accept" ? (
          !initialPassportId && (
            <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <Search className="w-3.5 h-3.5 text-emerald-700" />
                  Найти входящие партии ({filteredPendingList.length})
                </span>

                <div className="flex items-center gap-2">
                  {selectedPendingItems.length > 0 && (
                    <span className="text-xs font-bold text-emerald-800 bg-emerald-50 px-2.5 py-0.5 rounded-lg border border-emerald-200">
                      Выбрано: {selectedPendingItems.length}
                    </span>
                  )}
                  {filteredPendingList.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleAllVisiblePending}
                      className="h-8 px-3 rounded-lg bg-emerald-700/10 hover:bg-emerald-700/15 text-emerald-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <CheckSquare className="w-3.5 h-3.5" />
                      {allVisiblePendingSelected
                        ? "Снять все"
                        : `Выбрать все (${filteredPendingList.length})`}
                    </button>
                  )}
                </div>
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

              <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-64 overflow-y-auto bg-white">
                {filteredPendingList.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    На выбранном складе нет входящих партий
                  </div>
                ) : (
                  filteredPendingList.map((p) => {
                    const isSel = Boolean(selectedPendingMap[p.id]);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => togglePending(p)}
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
                Найти и выбрать товары ({filteredProducts.length})
              </span>

              <div className="flex items-center gap-2">
                {selectedDirectItems.length > 0 && (
                  <span className="text-xs font-bold text-[#8B1D1D] bg-red-50 px-2.5 py-0.5 rounded-lg border border-red-100">
                    Выбрано: {selectedDirectItems.length}
                  </span>
                )}
                {filteredProducts.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleAllVisibleProducts}
                    className="h-8 px-3 rounded-lg bg-[#8B1D1D]/10 hover:bg-[#8B1D1D]/15 text-[#8B1D1D] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                    {allVisibleProductsSelected
                      ? "Снять все"
                      : `Выбрать все (${filteredProducts.length})`}
                  </button>
                )}
              </div>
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

            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-64 overflow-y-auto bg-white">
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
                  const isSel = Boolean(selectedProductsMap[p.id]);
                  const unit = p.base_unit?.name || "кг";
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => toggleProduct(p)}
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

        {/* BLOCK 3: SELECTED ITEMS BASKET & DETAILS */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
              Выбрано к приемке: {activeSelectionCount}
            </span>
            {activeTotalByUnit.length > 0 && (
              <span
                className={cn(
                  "text-xs font-bold",
                  mode === "accept" ? "text-emerald-700" : "text-[#8B1D1D]"
                )}
              >
                {activeTotalByUnit.join(" + ")}
              </span>
            )}
          </div>

          {activeSelectionCount === 0 ? (
            <div className="bg-slate-50 border border-dashed border-slate-300 rounded-xl p-5 text-center text-xs text-slate-500">
              {mode === "accept"
                ? "Отметьте нужные входящие партии в списке выше, чтобы подтвердить приемку"
                : "Отметьте нужные товары в списке выше, чтобы оформить приход"}
            </div>
          ) : mode === "accept" ? (
            <div className="space-y-3">
              {selectedPendingItems.map(({ passport, actualQty, state }) => {
                const isPiece = isPieceBatch(passport);
                const unitName = passport.unit_name || "кг";
                const expectedQty = Number(passport.current_qty || 0);
                const numVal = parseFloat(actualQty.replace(",", "."));
                const deltaQty =
                  !Number.isNaN(numVal) && numVal > 0 ? numVal - expectedQty : 0;
                const rowErr =
                  Number.isNaN(numVal) || numVal <= 0
                    ? "Количество > 0"
                    : isPiece && !Number.isInteger(numVal)
                      ? "Только целое число"
                      : null;

                const stateChoices = STATE_OPTIONS.includes(state)
                  ? STATE_OPTIONS
                  : [state, ...STATE_OPTIONS];

                return (
                  <div
                    key={passport.id}
                    className={cn(
                      "rounded-xl border p-3.5 space-y-3",
                      rowErr
                        ? "border-red-300 bg-red-50/40"
                        : "border-amber-200 bg-amber-50/40"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-bold text-slate-900 text-sm">
                            Партия № {passport.passport_code}
                          </span>
                          <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">
                            Из «{passport.current_store_name}»
                          </span>
                        </div>
                        <div className="text-xs font-medium text-slate-700 mt-0.5">
                          {passport.product_name} • Отправлено:{" "}
                          <strong className="text-slate-900">
                            {formatQty(expectedQty, unitName)}
                          </strong>{" "}
                          • {formatProductionDate(passport.production_date)}
                        </div>
                        {passport.parent_passport_code && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Выделена из партии №{" "}
                            <span className="font-mono font-bold text-slate-700">
                              {passport.parent_passport_code}
                            </span>
                          </div>
                        )}
                      </div>

                      {!initialPassportId && (
                        <button
                          type="button"
                          onClick={() => removePendingItem(passport.id)}
                          className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer shrink-0"
                          title="Убрать из приемки"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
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
                            onChange={(e) =>
                              updatePendingItem(passport.id, { actualQty: e.target.value })
                            }
                            placeholder={isPiece ? "Целое число" : "Например: 198.5"}
                            className="w-full h-11 px-3.5 pr-12 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-emerald-700"
                          />
                          <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                            {unitName}
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
                          Состояние при приемке
                        </label>
                        <select
                          value={state}
                          onChange={(e) =>
                            updatePendingItem(passport.id, { state: e.target.value })
                          }
                          className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-emerald-700"
                        >
                          {stateChoices.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {deltaQty !== 0 && numVal > 0 && (
                      <div
                        className={cn(
                          "px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between border",
                          deltaQty < 0
                            ? "bg-amber-100/70 border-amber-300 text-amber-900"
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

                    {rowErr && (
                      <div className="text-xs font-semibold text-red-600">{rowErr}</div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-3">
              {selectedDirectItems.map(({ product, qty, state, customAttrs }) => {
                const prodFull = productsById[product.id] || product;
                const isPiece = isPieceProduct(prodFull);
                const unitName = prodFull.base_unit?.name || "кг";
                const val = parseFloat(qty.replace(",", "."));
                const rowErr =
                  qty !== "" && (Number.isNaN(val) || val <= 0)
                    ? "Количество должно быть > 0"
                    : qty !== "" && isPiece && !Number.isInteger(val)
                      ? "Для штучного товара введите целое число"
                      : null;

                return (
                  <div
                    key={prodFull.id}
                    className={cn(
                      "rounded-xl border p-3.5 space-y-3",
                      rowErr
                        ? "border-red-300 bg-red-50/40"
                        : "border-slate-200 bg-slate-50/60"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex items-start gap-2">
                        <Package className="w-4 h-4 text-[#8B1D1D] mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <div className="font-bold text-sm text-slate-900 break-words">
                            {prodFull.name}
                          </div>
                          <div className="font-mono text-xs text-slate-500">
                            ШК: {prodFull.barcode} • {unitName}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => removeDirectItem(prodFull.id)}
                        className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer shrink-0"
                        title="Убрать из прихода"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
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
                            onChange={(e) =>
                              updateDirectItem(prodFull.id, { qty: e.target.value })
                            }
                            placeholder={isPiece ? "Целое число" : "Например: 700"}
                            className="w-full h-11 px-3.5 pr-12 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
                          />
                          <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                            {unitName}
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
                          Состояние
                        </label>
                        <select
                          value={state}
                          onChange={(e) =>
                            updateDirectItem(prodFull.id, { state: e.target.value })
                          }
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

                    {prodFull.configured_attributes &&
                      prodFull.configured_attributes.length > 0 && (
                        <ProductConfiguredAttributesFields
                          attributes={prodFull.configured_attributes}
                          mode="INBOUND"
                          values={customAttrs}
                          onChange={(k, v) => updateDirectAttr(prodFull.id, k, v)}
                        />
                      )}

                    {rowErr && (
                      <div className="text-xs font-semibold text-red-600">{rowErr}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {mode === "direct" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-2 border-t border-slate-100">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  Номер партии / накладная
                </label>
                <input
                  ref={batchInputRef}
                  type="text"
                  required
                  value={batchNumber}
                  onChange={(e) => setBatchNumber(e.target.value)}
                  placeholder="Например: Ф00121"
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
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-2 border-t border-slate-100">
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
              disabled={
                isBusy ||
                !storageResponsible.trim() ||
                (mode === "accept"
                  ? !pendingItemsValid
                  : !directItemsValid || !storeId || !fromLocation.trim())
              }
              className={cn(
                "h-12 px-6 rounded-xl text-base font-bold text-white shadow-xs flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50",
                mode === "accept"
                  ? "bg-emerald-700 hover:bg-emerald-800"
                  : "bg-[#8B1D1D] hover:bg-[#701515]"
              )}
            >
              {isBusy ? (
                <>
                  <RotateCw className="w-5 h-5 animate-spin" />
                  {checkingBatch ? "Проверка накладной..." : "Оформление..."}
                </>
              ) : mode === "accept" ? (
                <>
                  <ShieldCheck className="w-5 h-5" />
                  Подтвердить приемку ({selectedPendingItems.length})
                  {pendingTotalByUnit.length > 0
                    ? ` • ${pendingTotalByUnit.join(" + ")}`
                    : ""}
                </>
              ) : (
                <>
                  <ArrowDownToLine className="w-5 h-5" />
                  Оформить приход ({selectedDirectItems.length})
                  {directTotalByUnit.length > 0
                    ? ` • ${directTotalByUnit.join(" + ")}`
                    : ""}
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      {/* Duplicate Waybill / Batch Number Confirmation Modal */}
      {duplicateWarning &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
            <div
              role="dialog"
              aria-modal="true"
              className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden p-5 sm:p-6 space-y-4"
            >
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-6 h-6" />
                </div>
                <div className="min-w-0 space-y-1">
                  <h2 className="text-base sm:text-lg font-bold text-slate-900 leading-snug">
                    Накладная «{duplicateWarning.batch_number}» уже существует
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                    Такой номер накладной уже зарегистрирован в базе данных (найдено партий:{" "}
                    <strong className="text-slate-900">
                      {duplicateWarning.exact_matches_count}
                    </strong>
                    ). Вы точно хотите продолжить оформление приемки с этим номером?
                  </p>
                </div>
              </div>

              {(duplicateWarning.stores.length > 0 ||
                duplicateWarning.products.length > 0 ||
                duplicateWarning.latest_production_date) && (
                <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3 text-xs text-amber-950 space-y-1">
                  {duplicateWarning.stores.length > 0 && (
                    <div>
                      <span className="text-amber-800">Склады:</span>{" "}
                      <strong>{duplicateWarning.stores.join(", ")}</strong>
                    </div>
                  )}
                  {duplicateWarning.products.length > 0 && (
                    <div>
                      <span className="text-amber-800">Товары:</span>{" "}
                      <strong>{duplicateWarning.products.join(", ")}</strong>
                    </div>
                  )}
                  {duplicateWarning.latest_production_date && (
                    <div>
                      <span className="text-amber-800">Дата выработки:</span>{" "}
                      <strong>
                        {formatProductionDate(duplicateWarning.latest_production_date)}
                      </strong>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setDuplicateWarning(null);
                    requestAnimationFrame(() => {
                      batchInputRef.current?.focus();
                      batchInputRef.current?.select();
                    });
                  }}
                  className="h-11 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-sm transition-colors cursor-pointer"
                >
                  Изменить
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDuplicateWarning(null);
                    directMutation.mutate();
                  }}
                  className="h-11 px-4 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-sm transition-colors cursor-pointer"
                >
                  Да, продолжить
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
