import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Eye,
  GitBranch,
  Layers,
  MapPin,
  Package,
  Plus,
  Printer,
  RotateCw,
  Scale,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
} from "lucide-react";
import { apiRequest, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { printPassportLabel, printPassportLabels } from "@/lib/printPassportLabel";
import { blockNonIntegerKeys, cn, formatDecimalInput, formatQty } from "@/lib/utils";
import type {
  PassportProcessResult,
  PassportRead,
  Product,
  Store,
  UnitOfMeasure,
} from "@/types/api";

type ProcessingMode = "KEEP_ON_STORE" | "PROCESS_AND_DISPATCH";

interface ProcessingOutputRow {
  tempId: string;
  productId: string;
  qty: string;
  state: string;
}

const DEFAULT_STATES = [
  "Охлажденное",
  "Заморозка",
  "Свежее",
  "Копченое",
  "Сухое",
];

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function isPieceProduct(product: Product | undefined): boolean {
  if (!product?.base_unit) return false;
  const code = (product.base_unit.code || "").toLowerCase();
  const name = (product.base_unit.name || "").toLowerCase();
  return code === "pcs" || name === "шт";
}

interface CatalogProductPickerProps {
  products: Product[];
  value: string;
  onChange: (productId: string) => void;
  canCreateProduct: boolean;
  onRequestCreate: () => void;
}

function CatalogProductPicker({
  products,
  value,
  onChange,
  canCreateProduct,
  onRequestCreate,
}: CatalogProductPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = products.find((p) => p.id === value);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const active = products.filter((p) => p.is_active);
    if (!q) return active.slice(0, 60);
    return active
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q) ||
          (p.sku && p.sku.toLowerCase().includes(q))
      )
      .slice(0, 60);
  }, [products, query]);

  useEffect(() => {
    if (!open) return;
    setTimeout(() => inputRef.current?.focus(), 20);
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "w-full h-11 px-3 rounded-xl border bg-white text-left text-base md:text-sm flex items-center justify-between gap-2 transition-colors cursor-pointer",
          open
            ? "border-[#8B1D1D] ring-1 ring-[#8B1D1D]/20"
            : "border-slate-300 hover:border-slate-400"
        )}
      >
        {selected ? (
          <span className="truncate font-semibold text-slate-900">
            {selected.name}{" "}
            <span className="font-mono font-normal text-slate-400 text-xs">
              ({selected.barcode} • {selected.base_unit?.name || "кг"})
            </span>
          </span>
        ) : (
          <span className="text-slate-400 text-sm">Выберите товар из справочника...</span>
        )}
        <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
      </button>

      {open && (
        <div className="absolute left-0 right-0 top-12 z-40 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
          <div className="p-2 border-b border-slate-100 bg-slate-50/70">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Поиск по названию или штрихкоду..."
                className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-200 bg-white text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
              />
            </div>
          </div>

          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-slate-400">
                Ничего не найдено по запросу «{query}»
              </div>
            ) : (
              filtered.map((p) => {
                const isSel = p.id === value;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      onChange(p.id);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={cn(
                      "w-full px-3 py-2.5 text-left text-sm flex items-center justify-between gap-2 hover:bg-slate-50 cursor-pointer transition-colors",
                      isSel && "bg-[#8B1D1D]/5 font-semibold text-[#8B1D1D]"
                    )}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-900">{p.name}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {p.barcode}
                        {p.category?.name ? ` • ${p.category.name}` : ""}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-mono shrink-0">
                      {p.base_unit?.name || "кг"}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {canCreateProduct && (
            <div className="p-2 border-t border-slate-100 bg-slate-50/70">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onRequestCreate();
                }}
                className="w-full h-10 px-3 rounded-lg text-xs font-bold text-[#8B1D1D] hover:bg-[#8B1D1D]/10 flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Создать товар в справочнике</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ProcessBatchPage() {
  const { code = "" } = useParams<{ code: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const canManageProducts = useMemo(() => {
    if (!user) return false;
    if (user.role === "SUPER_ADMIN") return true;
    return Boolean(user.permissions?.can_manage_products);
  }, [user]);

  const canOutbound = useMemo(() => {
    if (!user) return false;
    if (user.role === "SUPER_ADMIN" || user.role === "DIRECTOR") return true;
    return Boolean(user.permissions?.can_outbound);
  }, [user]);

  const { data: passport, isLoading: loadingPassport } = useQuery<PassportRead>({
    queryKey: ["passports", "process-target", code],
    queryFn: () =>
      apiRequest<PassportRead>(`/api/v1/passports/${encodeURIComponent(code)}`),
    enabled: Boolean(code),
  });

  const { data: stores = [] } = useQuery({
    queryKey: ["stores", "all-destinations"],
    queryFn: () => apiRequest<Store[]>("/api/v1/stores?include_all=true"),
  });

  const { data: products = [] } = useQuery({
    queryKey: ["products"],
    queryFn: () => apiRequest<Product[]>("/api/v1/products?limit=250"),
  });

  const { data: units = [] } = useQuery({
    queryKey: ["constructor", "units"],
    queryFn: () => apiRequest<UnitOfMeasure[]>("/api/v1/constructor/units"),
    enabled: canManageProducts,
  });

  const [initializedForId, setInitializedForId] = useState<string>("");
  const [inputQtyRaw, setInputQtyRaw] = useState<string>("");
  const [outputRows, setOutputRows] = useState<ProcessingOutputRow[]>([]);
  const [lossQtyRaw, setLossQtyRaw] = useState<string>("");
  const [lossReason, setLossReason] = useState<string>("");
  const [mode, setMode] = useState<ProcessingMode>("KEEP_ON_STORE");
  const [targetStoreId, setTargetStoreId] = useState<string>("");
  const [productionDate, setProductionDate] = useState<string>("");
  const [batchNumber, setBatchNumber] = useState<string>("");
  const [storageResponsible, setStorageResponsible] = useState<string>(
    user?.full_name || ""
  );
  const [notes, setNotes] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [completedResult, setCompletedResult] = useState<PassportProcessResult | null>(null);
  const [printingPassportId, setPrintingPassportId] = useState<string | null>(null);
  const [printingAll, setPrintingAll] = useState(false);

  // Quick product creation sub-card
  const [createForRowId, setCreateForRowId] = useState<string | null>(null);
  const [newProdName, setNewProdName] = useState<string>("");
  const [newProdBarcode, setNewProdBarcode] = useState<string>("");
  const [newProdUnitId, setNewProdUnitId] = useState<string>("");
  const [newProdError, setNewProdError] = useState<string | null>(null);

  useEffect(() => {
    if (!passport || initializedForId === passport.id) return;
    setInitializedForId(passport.id);
    setInputQtyRaw(formatDecimalInput(passport.current_qty));
    setLossQtyRaw("");
    setLossReason("");
    setMode("KEEP_ON_STORE");
    setTargetStoreId("");
    setProductionDate(
      passport.production_date || new Date().toISOString().slice(0, 10)
    );
    setBatchNumber(passport.batch_number || "");
    setStorageResponsible(user?.full_name || passport.current_storage_responsible || "");
    setNotes("");
    setErrorMessage(null);
    setOutputRows([
      {
        tempId: `row-${Date.now()}-1`,
        productId: "",
        qty: "",
        state: passport.current_state || "Охлажденное",
      },
    ]);
  }, [passport, initializedForId, user?.full_name]);

  const otherActiveStores = useMemo(() => {
    if (!passport) return [];
    return stores.filter((s) => s.is_active && s.id !== passport.current_store_id);
  }, [stores, passport]);

  useEffect(() => {
    if (mode !== "PROCESS_AND_DISPATCH" || otherActiveStores.length === 0) return;
    if (targetStoreId && otherActiveStores.some((s) => s.id === targetStoreId)) return;
    const preferred =
      (passport?.current_store_type === "PRODUCTION" &&
        otherActiveStores.find((s) => s.store_type === "FGS_WAREHOUSE")) ||
      otherActiveStores[0];
    if (preferred) setTargetStoreId(preferred.id);
  }, [mode, otherActiveStores, targetStoreId, passport?.current_store_type]);

  useEffect(() => {
    if (units.length > 0 && !newProdUnitId) {
      const kg = units.find((u) => u.code === "kg" || u.name.toLowerCase() === "кг");
      setNewProdUnitId((kg || units[0]).id);
    }
  }, [units, newProdUnitId]);

  const sourceProduct = useMemo(
    () => (passport ? products.find((p) => p.id === passport.product_id) : undefined),
    [products, passport]
  );

  const sourceUnit = passport?.unit_name || sourceProduct?.base_unit?.name || "кг";
  const sourceIsPiece = useMemo(() => {
    if (sourceProduct) return isPieceProduct(sourceProduct);
    return sourceUnit.toLowerCase() === "шт";
  }, [sourceProduct, sourceUnit]);

  const inputNum = useMemo(() => {
    const parsed = parseFloat(inputQtyRaw.replace(",", "."));
    return Number.isNaN(parsed) ? 0 : round3(parsed);
  }, [inputQtyRaw]);

  const availableQty = passport ? Number(passport.current_qty) : 0;
  const remainingSourceAfter = Math.max(0, round3(availableQty - inputNum));

  const resolvedRowProducts = useMemo(
    () =>
      outputRows.map((r) => ({
        row: r,
        product: products.find((p) => p.id === r.productId),
      })),
    [outputRows, products]
  );

  const totalOutputNum = useMemo(() => {
    return round3(
      outputRows.reduce((sum, r) => {
        const val = parseFloat(r.qty.replace(",", "."));
        return sum + (Number.isNaN(val) || val < 0 ? 0 : val);
      }, 0)
    );
  }, [outputRows]);

  const lossParsed = useMemo(() => {
    if (lossQtyRaw.trim() === "") return null;
    const val = parseFloat(lossQtyRaw.replace(",", "."));
    return Number.isNaN(val) ? NaN : round3(val);
  }, [lossQtyRaw]);

  const lossNum = lossParsed !== null && !Number.isNaN(lossParsed) ? lossParsed : 0;

  const allSelectedHaveProducts = resolvedRowProducts.every((rp) => Boolean(rp.product));
  const allOutputsMatchSourceUnit = useMemo(() => {
    if (!passport || resolvedRowProducts.length === 0 || !allSelectedHaveProducts) {
      return true;
    }
    const srcUnitId = sourceProduct?.base_unit_id;
    return resolvedRowProducts.every(({ product }) => {
      if (!product) return false;
      if (srcUnitId && product.base_unit_id) {
        return product.base_unit_id === srcUnitId;
      }
      return (product.base_unit?.name || "кг") === sourceUnit;
    });
  }, [passport, resolvedRowProducts, allSelectedHaveProducts, sourceProduct, sourceUnit]);

  const accountedNum = round3(totalOutputNum + lossNum);
  const unallocated = round3(inputNum - accountedNum);
  const lossPercent = inputNum > 0 ? Math.round((lossNum / inputNum) * 100 * 10) / 10 : 0;

  const inputValid = useMemo(() => {
    if (!passport || inputNum <= 0) return false;
    if (inputNum > availableQty + 0.0001) return false;
    if (sourceIsPiece && !Number.isInteger(inputNum)) return false;
    return true;
  }, [passport, inputNum, availableQty, sourceIsPiece]);

  const rowsValid = useMemo(() => {
    if (outputRows.length === 0) return false;
    return resolvedRowProducts.every(({ row, product }) => {
      if (!product || !row.state.trim()) return false;
      const q = parseFloat(row.qty.replace(",", "."));
      if (Number.isNaN(q) || q <= 0) return false;
      if (isPieceProduct(product) && !Number.isInteger(q)) return false;
      return true;
    });
  }, [outputRows, resolvedRowProducts]);

  const lossValid = useMemo(() => {
    if (lossParsed === null || Number.isNaN(lossParsed) || lossParsed < 0) return false;
    if (!allOutputsMatchSourceUnit && lossParsed > inputNum + 0.0001) return false;
    return true;
  }, [lossParsed, allOutputsMatchSourceUnit, inputNum]);

  const isBalanced = useMemo(() => {
    if (!inputValid || !rowsValid || !lossValid) return false;
    if (mode === "PROCESS_AND_DISPATCH" && !targetStoreId) return false;
    if (!allOutputsMatchSourceUnit) return true;
    return Math.abs(unallocated) <= 0.001;
  }, [
    inputValid,
    rowsValid,
    lossValid,
    mode,
    targetStoreId,
    allOutputsMatchSourceUnit,
    unallocated,
  ]);

  const stateOptions = useMemo(() => {
    const base = [...DEFAULT_STATES];
    if (passport?.current_state && !base.includes(passport.current_state)) {
      base.unshift(passport.current_state);
    }
    return base;
  }, [passport]);

  const createProductMutation = useMutation({
    mutationFn: async () => {
      const cleanName = newProdName.trim();
      const cleanBarcode = newProdBarcode.trim();
      if (cleanName.length < 2) throw new Error("Введите название товара (минимум 2 символа)");
      if (!cleanBarcode) throw new Error("Укажите штрихкод товара");
      if (!newProdUnitId) throw new Error("Выберите единицу измерения");
      return apiRequest<Product>("/api/v1/products", {
        method: "POST",
        body: JSON.stringify({
          name: cleanName,
          barcode: cleanBarcode,
          base_unit_id: newProdUnitId,
          initial_stock_base: 0,
        }),
      });
    },
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
      if (createForRowId) {
        setOutputRows((prev) =>
          prev.map((r) => (r.tempId === createForRowId ? { ...r, productId: created.id } : r))
        );
      }
      setCreateForRowId(null);
      setNewProdName("");
      setNewProdBarcode("");
      setNewProdError(null);
    },
    onError: (err) => {
      setNewProdError(
        err instanceof ApiError || err instanceof Error ? err.message : "Не удалось создать товар"
      );
    },
  });

  const processMutation = useMutation({
    mutationFn: async () => {
      if (!passport) throw new Error("Не выбрана исходная партия");
      if (!inputValid) throw new Error("Проверьте количество сырья, взятое в переработку");
      if (!rowsValid) throw new Error("Заполните все позиции выхода корректным количеством");
      if (!lossValid) throw new Error("Укажите потери вручную (введите 0, если потерь нет)");
      if (allOutputsMatchSourceUnit && Math.abs(unallocated) > 0.001) {
        throw new Error(
          unallocated > 0
            ? `Баланс не сходится: не распределено ${formatQty(unallocated, sourceUnit)}`
            : `Превышение баланса на ${formatQty(Math.abs(unallocated), sourceUnit)}`
        );
      }
      if (!storageResponsible.trim()) throw new Error("Укажите ответственного за хранение");
      if (mode === "PROCESS_AND_DISPATCH" && !targetStoreId) {
        throw new Error("Выберите склад назначения для отправки");
      }

      return apiRequest<PassportProcessResult>(
        `/api/v1/passports/${encodeURIComponent(passport.id)}/process`,
        {
          method: "POST",
          body: JSON.stringify({
            input_qty: inputNum,
            outputs: outputRows.map((r) => ({
              product_id: r.productId,
              qty: Number(r.qty.replace(",", ".")),
              state: r.state.trim(),
            })),
            loss_qty: lossNum,
            loss_reason: lossReason.trim() || null,
            storage_responsible: storageResponsible.trim(),
            mode,
            target_store_id: mode === "PROCESS_AND_DISPATCH" ? targetStoreId : null,
            production_date: productionDate || null,
            batch_number: batchNumber.trim() || null,
            notes: notes.trim() || null,
          }),
        }
      );
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setCompletedResult(res);
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Ошибка при проведении переработки"
      );
    },
  });

  const handleAddRow = () => {
    setOutputRows((prev) => [
      ...prev,
      {
        tempId: `row-${Date.now()}-${prev.length + 1}`,
        productId: "",
        qty: "",
        state: passport?.current_state || "Охлажденное",
      },
    ]);
  };

  const handleRemoveRow = (tempId: string) => {
    if (outputRows.length <= 1) return;
    setOutputRows((prev) => prev.filter((r) => r.tempId !== tempId));
  };

  const handleUpdateRow = (tempId: string, patch: Partial<ProcessingOutputRow>) => {
    setOutputRows((prev) => prev.map((r) => (r.tempId === tempId ? { ...r, ...patch } : r)));
  };

  const handleFillRemainingLoss = () => {
    if (!allOutputsMatchSourceUnit || unallocated <= 0) return;
    const nextLoss = round3(lossNum + unallocated);
    setLossQtyRaw(String(nextLoss));
  };

  const handlePrintChildLabel = async (cp: PassportRead) => {
    if (printingPassportId || printingAll) return;
    setPrintingPassportId(cp.id);
    try {
      await printPassportLabel(cp);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Ошибка печати этикетки");
    } finally {
      setPrintingPassportId(null);
    }
  };

  const handlePrintAllLabels = async () => {
    if (!completedResult || printingAll || printingPassportId) return;
    const targets = completedResult.created_passports || completedResult.child_passports || [];
    if (targets.length === 0) return;
    setPrintingAll(true);
    try {
      await printPassportLabels(targets);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Ошибка пакетной печати");
    } finally {
      setPrintingAll(false);
    }
  };

  // =========================================================================
  // SUCCESS SCREEN (Mandatory Created Batch Codes + Group Dispatch Handoff)
  // =========================================================================
  if (completedResult) {
    const created = completedResult.created_passports || completedResult.child_passports || [];
    const activeCreated = created.filter(
      (p) =>
        (p.status === "IN_STOCK" || p.status === "IN_PRODUCTION") &&
        Number(p.current_qty) > 0
    );

    return (
      <div className="max-w-lg mx-auto py-4 sm:py-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
          <div className="text-center space-y-2">
            <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-9 h-9" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
              Переработка успешно проведена
            </h1>
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 space-y-1">
              <div className="font-mono font-extrabold text-base text-emerald-900">
                Акт {completedResult.act_code}
              </div>
              <div className="text-xs text-emerald-800 flex flex-wrap items-center justify-center gap-1.5">
                <span>Исходная партия № {completedResult.source_passport.passport_code}</span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                <span>Создано: {created.length}</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 border border-slate-200 rounded-xl p-3">
            <div>
              <div className="text-[10px] font-bold uppercase text-slate-400">Взято</div>
              <div className="text-sm font-extrabold text-slate-900 tabular-nums">
                {formatQty(completedResult.input_qty, sourceUnit)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase text-slate-400">Выход</div>
              <div className="text-sm font-extrabold text-emerald-700 tabular-nums">
                {formatQty(completedResult.output_qty, sourceUnit)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase text-slate-400">Потери</div>
              <div className="text-sm font-extrabold text-amber-700 tabular-nums">
                {formatQty(completedResult.loss_qty, sourceUnit)} ({completedResult.loss_percent}%)
              </div>
            </div>
          </div>

          <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
            {created.map((cp) => (
              <div
                key={cp.id}
                className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-bold text-sm text-slate-900">
                      Партия № {cp.passport_code}
                    </span>
                    <span
                      className={cn(
                        "text-[10px] font-bold px-2 py-0.5 rounded-full",
                        cp.status === "IN_TRANSIT"
                          ? "bg-amber-100 text-amber-800"
                          : "bg-emerald-100 text-emerald-800"
                      )}
                    >
                      {cp.status === "IN_TRANSIT" ? "В пути" : "На складе"}
                    </span>
                  </div>
                  <div className="text-xs font-medium text-slate-700 truncate mt-0.5">
                    {cp.product_name}
                  </div>
                  <div className="text-xs font-bold text-[#8B1D1D] mt-0.5">
                    {formatQty(cp.current_qty, cp.unit_name)} • {cp.current_state}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={printingPassportId === cp.id}
                    onClick={() => handlePrintChildLabel(cp)}
                    className="h-9 px-2.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 cursor-pointer"
                    title="Печать этикетки"
                  >
                    <Printer className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(`/passports/${encodeURIComponent(cp.passport_code)}`)
                    }
                    className="h-9 px-2.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 cursor-pointer"
                    title="Открыть паспорт"
                  >
                    <Eye className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-2.5">
            {created.length > 0 && (
              <button
                type="button"
                disabled={printingAll}
                onClick={handlePrintAllLabels}
                className="w-full h-12 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {printingAll ? (
                  <RotateCw className="w-5 h-5 animate-spin" />
                ) : (
                  <Printer className="w-5 h-5" />
                )}
                Печать всех этикеток ({created.length})
              </button>
            )}

            {canOutbound && activeCreated.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  navigate("/terminal/dispatch", {
                    state: {
                      preselectedPassports: activeCreated,
                      initialFromStoreId: activeCreated[0]?.current_store_id,
                    },
                  })
                }
                className="w-full h-12 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-base flex items-center justify-center gap-2 cursor-pointer"
              >
                <Send className="w-5 h-5" />
                Отправить эти партии группой ({activeCreated.length}) →
              </button>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() =>
                  navigate(
                    `/passports/${encodeURIComponent(
                      completedResult.source_passport.passport_code
                    )}`
                  )
                }
                className="h-12 rounded-xl bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-semibold text-sm flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Eye className="w-4 h-4" />
                Исходный паспорт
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
  // MAIN 4-BLOCK PROCESSING FORM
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
            <GitBranch className="w-5 h-5 text-[#8B1D1D] shrink-0" />
            <span>Переработка партии № {passport?.passport_code || code}</span>
          </h1>
          {passport && (
            <p className="text-xs text-slate-500 mt-0.5 break-words">
              {passport.current_store_name} • {passport.product_name}
            </p>
          )}
        </div>
      </div>

      {loadingPassport ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
          <RotateCw className="w-6 h-6 animate-spin mx-auto mb-2 text-[#8B1D1D]" />
          Загрузка данных партии...
        </div>
      ) : !passport ? (
        <div className="bg-white border border-red-200 rounded-2xl p-6 text-center space-y-3">
          <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
          <div className="font-bold text-slate-900">Партия № {code} не найдена</div>
          <button
            type="button"
            onClick={() => navigate("/terminal")}
            className="h-11 px-5 rounded-xl bg-[#8B1D1D] text-white font-semibold text-sm cursor-pointer"
          >
            В терминал
          </button>
        </div>
      ) : availableQty <= 0 ||
        (passport.status !== "IN_STOCK" && passport.status !== "IN_PRODUCTION") ? (
        <div className="bg-white border border-amber-200 rounded-2xl p-6 text-center space-y-3">
          <AlertCircle className="w-8 h-8 text-amber-600 mx-auto" />
          <div className="font-bold text-slate-900">
            Партия № {passport.passport_code} недоступна для переработки
          </div>
          <p className="text-xs text-slate-500">
            Текущий остаток: {formatQty(availableQty, passport.unit_name)}
          </p>
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="h-11 px-5 rounded-xl bg-slate-800 text-white font-semibold text-sm cursor-pointer"
          >
            Назад
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setErrorMessage(null);
            processMutation.mutate();
          }}
          className="space-y-4"
        >
          {errorMessage && (
            <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-3 rounded-xl text-sm flex items-start gap-2">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* BLOCK 1: Source Material */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3.5 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                <Package className="w-4 h-4 text-[#8B1D1D]" />
                1. Исходное сырье / материал
              </span>
              <span className="text-xs font-bold text-slate-700 bg-slate-100 px-2.5 py-1 rounded-lg">
                Доступно: {formatQty(availableQty, sourceUnit)}
              </span>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-sm text-slate-900 truncate">
                  {passport.product_name}
                </div>
                <div className="text-xs text-slate-500">
                  {passport.current_store_name} • {passport.current_state}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInputQtyRaw(formatDecimalInput(availableQty))}
                className="text-xs font-bold text-[#8B1D1D] bg-red-50 px-3 py-1.5 rounded-lg border border-red-200 shrink-0 cursor-pointer"
              >
                Всё ({formatQty(availableQty)})
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <Scale className="w-3.5 h-3.5 text-slate-400" />
                  Взять в переработку ({sourceUnit})
                </label>
                <div className="relative">
                  <input
                    type="number"
                    inputMode={sourceIsPiece ? "numeric" : "decimal"}
                    step={sourceIsPiece ? "1" : "any"}
                    min={sourceIsPiece ? "1" : "0.001"}
                    max={availableQty}
                    required
                    value={inputQtyRaw}
                    onKeyDown={sourceIsPiece ? blockNonIntegerKeys : undefined}
                    onChange={(e) => setInputQtyRaw(e.target.value)}
                    className="w-full h-11 px-3.5 pr-12 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
                  />
                  <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    {sourceUnit}
                  </span>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 flex flex-col justify-center">
                <span className="text-[11px] font-semibold text-slate-500">
                  Останется в исходной партии:
                </span>
                <span className="text-base font-extrabold text-slate-900 tabular-nums">
                  {formatQty(remainingSourceAfter, sourceUnit)}
                </span>
              </div>
            </div>
          </div>

          {/* BLOCK 2: Output Products (1 -> N) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3.5 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-[#8B1D1D]" />
                2. Выходная продукция ({outputRows.length})
              </span>
            </div>

            {/* Inline Create Product Sub-Drawer */}
            {createForRowId && (
              <div className="bg-red-50/50 border border-[#8B1D1D]/30 rounded-xl p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#8B1D1D]">
                    Новый товар в справочнике
                  </span>
                  <button
                    type="button"
                    onClick={() => setCreateForRowId(null)}
                    className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Закрыть
                  </button>
                </div>
                {newProdError && (
                  <div className="text-xs font-semibold text-red-600">{newProdError}</div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="text"
                    value={newProdName}
                    onChange={(e) => setNewProdName(e.target.value)}
                    placeholder="Название товара..."
                    className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm"
                  />
                  <input
                    type="text"
                    value={newProdBarcode}
                    onChange={(e) => setNewProdBarcode(e.target.value)}
                    placeholder="Штрихкод..."
                    className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm"
                  />
                  <select
                    value={newProdUnitId}
                    onChange={(e) => setNewProdUnitId(e.target.value)}
                    className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm"
                  >
                    {units.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={createProductMutation.isPending}
                  onClick={() => createProductMutation.mutate()}
                  className="h-10 px-4 rounded-xl bg-[#8B1D1D] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                >
                  {createProductMutation.isPending ? "Сохранение..." : "Создать и выбрать"}
                </button>
              </div>
            )}

            <div className="space-y-3">
              {outputRows.map((row, idx) => {
                const prod = products.find((p) => p.id === row.productId);
                const rowPiece = isPieceProduct(prod);
                const rowUnit = prod?.base_unit?.name || sourceUnit;

                return (
                  <div
                    key={row.tempId}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-600">
                        Позиция #{idx + 1}
                      </span>
                      {outputRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveRow(row.tempId)}
                          className="h-8 px-2.5 rounded-lg text-xs font-semibold text-red-600 hover:bg-red-50 flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Удалить
                        </button>
                      )}
                    </div>

                    <CatalogProductPicker
                      products={products}
                      value={row.productId}
                      onChange={(pid) => handleUpdateRow(row.tempId, { productId: pid })}
                      canCreateProduct={canManageProducts}
                      onRequestCreate={() => {
                        setNewProdError(null);
                        setCreateForRowId(row.tempId);
                      }}
                    />

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-slate-500 block">
                          Количество ({rowUnit})
                        </label>
                        <input
                          type="number"
                          inputMode={rowPiece ? "numeric" : "decimal"}
                          step={rowPiece ? "1" : "any"}
                          min={rowPiece ? "1" : "0.001"}
                          required
                          value={row.qty}
                          onKeyDown={rowPiece ? blockNonIntegerKeys : undefined}
                          onChange={(e) => handleUpdateRow(row.tempId, { qty: e.target.value })}
                          placeholder={rowPiece ? "Целое число" : "Например: 120"}
                          className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-slate-500 block">
                          Состояние
                        </label>
                        <select
                          value={row.state}
                          onChange={(e) => handleUpdateRow(row.tempId, { state: e.target.value })}
                          className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                        >
                          {stateOptions.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleAddRow}
              className="w-full h-11 rounded-xl border border-dashed border-slate-300 hover:border-[#8B1D1D] text-slate-700 hover:text-[#8B1D1D] font-bold text-sm flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <Plus className="w-4 h-4" />
              Добавить выходную позицию
            </button>
          </div>

          {/* BLOCK 3: Manual Losses & Live Balance */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3.5 shadow-xs">
            <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-amber-600" />
              3. Потери (ввод вручную) и контроль баланса
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-600">
                    Потери / отходы ({sourceUnit})
                  </label>
                  {allOutputsMatchSourceUnit && unallocated > 0 && (
                    <button
                      type="button"
                      onClick={handleFillRemainingLoss}
                      className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md cursor-pointer"
                    >
                      В потери (+{formatQty(unallocated)})
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  min="0"
                  required
                  value={lossQtyRaw}
                  onChange={(e) => setLossQtyRaw(e.target.value)}
                  placeholder="Введите 0, если без потерь"
                  className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-[#8B1D1D]"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-600">
                  Причина потерь (опционально)
                </label>
                <input
                  type="text"
                  value={lossReason}
                  onChange={(e) => setLossReason(e.target.value)}
                  placeholder="Кость, усушка, зачистка..."
                  className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                />
              </div>
            </div>

            {/* Balance Status Bar */}
            <div
              className={cn(
                "rounded-xl p-3.5 border text-xs sm:text-sm flex flex-wrap items-center justify-between gap-2",
                allOutputsMatchSourceUnit
                  ? Math.abs(unallocated) <= 0.001 && lossValid
                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : "bg-amber-50 border-amber-200 text-amber-900"
                  : "bg-slate-50 border-slate-200 text-slate-800"
              )}
            >
              <div>
                <span className="font-bold">
                  Выход: {formatQty(totalOutputNum)} + Потери: {formatQty(lossNum)} ({lossPercent}%)
                </span>
                {allOutputsMatchSourceUnit && (
                  <div className="text-xs opacity-90 mt-0.5">
                    {Math.abs(unallocated) <= 0.001 && lossValid
                      ? "Баланс сходится 100%"
                      : unallocated > 0
                        ? `Не распределено: ${formatQty(unallocated, sourceUnit)}`
                        : `Превышение на ${formatQty(Math.abs(unallocated), sourceUnit)}`}
                  </div>
                )}
              </div>
              <span className="font-mono font-bold text-xs">
                Взято: {formatQty(inputNum, sourceUnit)}
              </span>
            </div>
          </div>

          {/* BLOCK 4: Completion Mode & Meta */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3.5 shadow-xs">
            <span className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-700" />
              4. Что сделать с полученными партиями
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setMode("KEEP_ON_STORE")}
                className={cn(
                  "h-12 px-4 rounded-xl border font-bold text-sm flex items-center justify-center gap-2 cursor-pointer transition-all",
                  mode === "KEEP_ON_STORE"
                    ? "bg-[#8B1D1D] text-white border-[#8B1D1D] shadow-xs"
                    : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                )}
              >
                Оставить на текущем складе
              </button>

              <button
                type="button"
                disabled={!canOutbound}
                onClick={() => setMode("PROCESS_AND_DISPATCH")}
                className={cn(
                  "h-12 px-4 rounded-xl border font-bold text-sm flex items-center justify-center gap-2 cursor-pointer transition-all disabled:opacity-50",
                  mode === "PROCESS_AND_DISPATCH"
                    ? "bg-[#8B1D1D] text-white border-[#8B1D1D] shadow-xs"
                    : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                )}
              >
                Переработать и отправить →
              </button>
            </div>

            {mode === "PROCESS_AND_DISPATCH" && (
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wide text-slate-600 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  Куда отправить результаты →
                </label>
                <select
                  value={targetStoreId}
                  onChange={(e) => setTargetStoreId(e.target.value)}
                  required
                  className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
                >
                  <option value="">-- Выберите целевой склад --</option>
                  {otherActiveStores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} {s.code ? `(${s.code})` : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-600">Дата выработки</label>
                <input
                  type="date"
                  value={productionDate}
                  onChange={(e) => setProductionDate(e.target.value)}
                  className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-600">Номер партии</label>
                <input
                  type="text"
                  value={batchNumber}
                  onChange={(e) => setBatchNumber(e.target.value)}
                  className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-600 flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-slate-400" />
                  Ответственный за смену / участок
                </label>
                <input
                  type="text"
                  required
                  value={storageResponsible}
                  onChange={(e) => setStorageResponsible(e.target.value)}
                  className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-600">Примечание (опционально)</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Комментарий к акту..."
                  className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800"
                />
              </div>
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
                disabled={processMutation.isPending || !isBalanced || !storageResponsible.trim()}
                className="h-12 px-6 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {processMutation.isPending ? (
                  <>
                    <RotateCw className="w-5 h-5 animate-spin" />
                    Проведение...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-5 h-5" />
                    Провести переработку
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
