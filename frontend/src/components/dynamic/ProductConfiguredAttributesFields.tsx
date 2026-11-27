import type { ConfiguredAttribute } from "@/types/api";

interface ProductConfiguredAttributesFieldsProps {
  attributes?: ConfiguredAttribute[] | null;
  mode: "INBOUND" | "OUTBOUND";
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
}

export function ProductConfiguredAttributesFields({
  attributes = [],
  mode,
  values,
  onChange,
}: ProductConfiguredAttributesFieldsProps) {
  const relevant = (attributes || []).filter(
    (attr) => attr.applies_to === mode || attr.applies_to === "BOTH"
  );

  if (relevant.length === 0) return null;

  return (
    <div className="space-y-2.5 pt-2 border-t border-slate-100">
      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
        Дополнительные поля товара
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {relevant.map((attr) => {
          const val = values[attr.key] ?? attr.default_value ?? "";

          if (attr.field_type === "SELECT") {
            return (
              <div key={attr.id || attr.key} className="space-y-1">
                <label className="font-semibold text-slate-700 text-xs">
                  {attr.label}
                  {attr.is_required && <span className="text-red-500 ml-0.5">*</span>}
                </label>
                <select
                  value={String(val || "")}
                  onChange={(e) => onChange(attr.key, e.target.value)}
                  className="w-full h-11 md:h-9 px-3 bg-white border border-slate-300 rounded-lg text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D] cursor-pointer"
                >
                  <option value="">-- Выберите --</option>
                  {(attr.options || []).map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            );
          }

          return (
            <div key={attr.id || attr.key} className="space-y-1">
              <label className="font-semibold text-slate-700 text-xs">
                {attr.label}
                {attr.is_required && <span className="text-red-500 ml-0.5">*</span>}
              </label>
              <input
                type={
                  attr.field_type === "NUMBER"
                    ? "number"
                    : attr.field_type === "DATE"
                      ? "date"
                      : "text"
                }
                step={attr.field_type === "NUMBER" ? "any" : undefined}
                value={val === null || val === undefined ? "" : String(val)}
                onChange={(e) => onChange(attr.key, e.target.value)}
                placeholder={`Укажите ${attr.label.toLowerCase()}...`}
                className="w-full h-11 md:h-9 px-3 bg-white border border-slate-300 rounded-lg text-base md:text-sm text-slate-800 focus:outline-none focus:border-[#8B1D1D]"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
