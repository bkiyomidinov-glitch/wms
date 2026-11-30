import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/api";
import { cn, ROLE_LABELS } from "@/lib/utils";
import type { EmployeeOption } from "@/types/api";

interface ResponsibleSelectProps {
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  focusBorderClassName?: string;
  placeholder?: string;
}

/**
 * Выпадающий список активных сотрудников компании для выбора ответственного за операцию / хранение.
 */
export function ResponsibleSelect({
  value,
  onChange,
  required = true,
  focusBorderClassName = "focus:border-[#8B1D1D]",
  placeholder = "-- Выберите сотрудника --",
}: ResponsibleSelectProps) {
  const { data: employees = [] } = useQuery<EmployeeOption[]>({
    queryKey: ["users", "responsible-options"],
    queryFn: () => apiRequest<EmployeeOption[]>("/api/v1/users/responsible-options"),
  });

  const cleanValue = value.trim();
  const hasMatchInList = Boolean(
    cleanValue && employees.some((emp) => emp.full_name === cleanValue)
  );

  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      required={required}
      className={cn(
        "w-full h-11 px-3 bg-white border border-slate-300 rounded-xl text-base md:text-sm font-medium text-slate-800 focus:outline-none cursor-pointer",
        focusBorderClassName
      )}
    >
      <option value="">{placeholder}</option>
      {cleanValue && !hasMatchInList && (
        <option value={cleanValue}>{cleanValue}</option>
      )}
      {employees.map((emp) => {
        const meta = emp.shift_name || ROLE_LABELS[emp.role] || "";
        return (
          <option key={emp.id} value={emp.full_name}>
            {emp.full_name}
            {meta ? ` (${meta})` : ""}
          </option>
        );
      })}
    </select>
  );
}
