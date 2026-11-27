import { useState } from "react";
import { createPortal } from "react-dom";
import { CheckSquare, Search, Square, X } from "lucide-react";
import { cn } from "@/lib/utils";

interface WarehouseFilterModalProps {
  isOpen: boolean;
  onClose: () => void;
  stores: { id: string; name: string; code?: string | null }[];
  products: { id: string; name: string; barcode: string }[];
  selectedStoreIds: string[];
  onSelectStoreIds: (ids: string[]) => void;
  selectedProductIds: string[];
  onSelectProductIds: (ids: string[]) => void;
  onReset: () => void;
}

export function WarehouseFilterModal({
  isOpen,
  onClose,
  stores,
  products,
  selectedStoreIds,
  onSelectStoreIds,
  selectedProductIds,
  onSelectProductIds,
  onReset,
}: WarehouseFilterModalProps) {
  const [activeTab, setActiveTab] = useState<"stores" | "products">("stores");
  const [storeSearch, setStoreSearch] = useState("");
  const [productSearch, setProductSearch] = useState("");

  if (!isOpen) return null;

  const filteredStores = stores.filter(
    (s) =>
      s.name.toLowerCase().includes(storeSearch.toLowerCase()) ||
      (s.code && s.code.toLowerCase().includes(storeSearch.toLowerCase()))
  );

  const filteredProducts = products.filter(
    (p) =>
      p.name.toLowerCase().includes(productSearch.toLowerCase()) ||
      p.barcode.includes(productSearch)
  );

  const toggleStore = (id: string) => {
    if (selectedStoreIds.includes(id)) {
      onSelectStoreIds(selectedStoreIds.filter((x) => x !== id));
    } else {
      onSelectStoreIds([...selectedStoreIds, id]);
    }
  };

  const toggleProduct = (id: string) => {
    if (selectedProductIds.includes(id)) {
      onSelectProductIds(selectedProductIds.filter((x) => x !== id));
    } else {
      onSelectProductIds([...selectedProductIds, id]);
    }
  };

  const activeCount = selectedStoreIds.length + selectedProductIds.length;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-lg overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900">Фильтры складов</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Выберите интересующие склады или товары для отбора
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 2 Clean Tabs */}
        <div className="px-5 pt-3 border-b border-slate-100 flex gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("stores")}
            className={cn(
              "pb-2.5 px-3 text-xs font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5",
              activeTab === "stores"
                ? "border-[#8B1D1D] text-[#8B1D1D]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            )}
          >
            <span>По складам</span>
            {selectedStoreIds.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[#FEF2F2] text-[#8B1D1D] font-bold">
                {selectedStoreIds.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("products")}
            className={cn(
              "pb-2.5 px-3 text-xs font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5",
              activeTab === "products"
                ? "border-[#8B1D1D] text-[#8B1D1D]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            )}
          >
            <span>По продуктам</span>
            {selectedProductIds.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[#FEF2F2] text-[#8B1D1D] font-bold">
                {selectedProductIds.length}
              </span>
            )}
          </button>
        </div>

        {/* Tab Content */}
        <div className="p-5 overflow-y-auto flex-1 space-y-3">
          {activeTab === "stores" ? (
            <>
              <div className="relative">
                <Search className="absolute left-3 top-2.5 w-3.5 h-3.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Поиск склада по имени или коду..."
                  value={storeSearch}
                  onChange={(e) => setStoreSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-hidden focus:border-[#8B1D1D]"
                />
              </div>

              <div className="space-y-1 max-h-60 overflow-y-auto pt-1">
                {filteredStores.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-4">Склады не найдены</p>
                ) : (
                  filteredStores.map((s) => {
                    const isSelected = selectedStoreIds.includes(s.id);
                    return (
                      <div
                        key={s.id}
                        onClick={() => toggleStore(s.id)}
                        className={cn(
                          "flex items-center justify-between p-2.5 rounded-lg text-xs cursor-pointer transition-colors border",
                          isSelected
                            ? "bg-red-50/60 border-red-200 text-[#8B1D1D] font-semibold"
                            : "hover:bg-slate-50 border-transparent text-slate-700"
                        )}
                      >
                        <div className="flex items-center gap-2.5">
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-[#8B1D1D]" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-300" />
                          )}
                          <span>{s.name}</span>
                        </div>
                        {s.code && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                            {s.code}
                          </span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <>
              <div className="relative">
                <Search className="absolute left-3 top-2.5 w-3.5 h-3.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Поиск товара по названию или штрихкоду..."
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-hidden focus:border-[#8B1D1D]"
                />
              </div>

              <div className="space-y-1 max-h-60 overflow-y-auto pt-1">
                {filteredProducts.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-4">Товары не найдены</p>
                ) : (
                  filteredProducts.map((p) => {
                    const isSelected = selectedProductIds.includes(p.id);
                    return (
                      <div
                        key={p.id}
                        onClick={() => toggleProduct(p.id)}
                        className={cn(
                          "flex items-center justify-between p-2.5 rounded-lg text-xs cursor-pointer transition-colors border",
                          isSelected
                            ? "bg-red-50/60 border-red-200 text-[#8B1D1D] font-semibold"
                            : "hover:bg-slate-50 border-transparent text-slate-700"
                        )}
                      >
                        <div className="flex items-center gap-2.5">
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-[#8B1D1D]" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-300" />
                          )}
                          <span>{p.name}</span>
                        </div>
                        <span className="text-[10px] font-mono text-slate-400">{p.barcode}</span>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/60 flex items-center justify-between">
          <button
            type="button"
            onClick={onReset}
            disabled={activeCount === 0}
            className="text-xs font-medium text-slate-500 hover:text-red-700 disabled:opacity-40 disabled:hover:text-slate-500 transition-colors cursor-pointer"
          >
            Сбросить фильтры
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#8B1D1D] hover:bg-[#6e1717] rounded-lg transition-colors cursor-pointer shadow-xs"
          >
            Применить
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
