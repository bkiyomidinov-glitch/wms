import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  Inbox,
  Printer,
  RotateCw,
  ShieldCheck,
  User,
} from "lucide-react";
import { apiRequest, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { printPassportLabel, printPassportLabels } from "@/lib/printPassportLabel";
import { blockNonIntegerKeys, cn, formatDecimalInput, formatQty } from "@/lib/utils";
import type { DispatchGroupAcceptResult, PassportRead } from "@/types/api";

const STATE_OPTIONS = [
  "Охлажденное",
  "Заморозка",
  "Свежее",
  "Копченое",
  "Сухое",
];

interface GroupAcceptRowState {
  passport: PassportRead;
  qty: string;
  state: string;
}

export function AcceptGroupPage() {
  const { groupId = "" } = useParams<{ groupId: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [rows, setRows] = useState<GroupAcceptRowState[]>([]);
  const [storageResponsible, setStorageResponsible] = useState<string>(
    user?.full_name || ""
  );
  const [notes, setNotes] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successResult, setSuccessResult] = useState<DispatchGroupAcceptResult | null>(null);
  const [printingAll, setPrintingAll] = useState(false);

  const { data: pendingPassports = [], isLoading } = useQuery<PassportRead[]>({
    queryKey: ["passports", "pending-receipts"],
    queryFn: () => apiRequest<PassportRead[]>("/api/v1/passports/pending-receipts"),
  });

  const groupItems = useMemo(
    () => pendingPassports.filter((p) => p.dispatch_group_id === groupId),
    [pendingPassports, groupId]
  );

  const groupMeta = groupItems[0]?.dispatch_group || null;

  useEffect(() => {
    if (!storageResponsible && user?.full_name) {
      setStorageResponsible(user.full_name);
    }
    if (groupItems.length > 0 && rows.length === 0) {
      setRows(
        groupItems.map((p) => ({
          passport: p,
          qty: formatDecimalInput(p.current_qty),
          state: p.current_state || "Охлажденное",
        }))
      );
    }
  }, [groupItems, rows.length, user?.full_name, storageResponsible]);

  const rowsValid = useMemo(() => {
    if (rows.length === 0) return false;
    return rows.every(({ passport, qty, state }) => {
      const val = parseFloat(qty.replace(",", "."));
      if (Number.isNaN(val) || val <= 0) return false;
      if ((passport.unit_name || "").trim().toLowerCase() === "шт" && !Number.isInteger(val)) {
        return false;
      }
      if (!state.trim()) return false;
      return true;
    });
  }, [rows]);

  const acceptMutation = useMutation({
    mutationFn: async () => {
      if (!groupId) throw new Error("Не указана группа приемки");
      if (!rowsValid) throw new Error("Проверьте количество и состояние по всем позициям");
      if (!storageResponsible.trim()) throw new Error("Укажите ответственного за хранение");

      return apiRequest<DispatchGroupAcceptResult>(
        `/api/v1/passports/dispatch-groups/${groupId}/accept`,
        {
          method: "POST",
          body: JSON.stringify({
            storage_responsible: storageResponsible.trim(),
            notes: notes.trim() || null,
            items: rows.map(({ passport, qty, state }) => ({
              passport_id: passport.id,
              actual_qty: Number(qty.replace(",", ".")),
              state: state.trim(),
            })),
          }),
        }
      );
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["passports"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
      setErrorMessage(null);
      setSuccessResult(res);
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Не удалось принять группу партий"
      );
    },
  });

  const handlePrintAll = async (list: PassportRead[]) => {
    if (printingAll || list.length === 0) return;
    setPrintingAll(true);
    try {
      await printPassportLabels(list);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Ошибка печати этикеток");
    } finally {
      setPrintingAll(false);
    }
  };

  // =========================================================================
  // SUCCESS SCREEN
  // =========================================================================
  if (successResult) {
    const dg = successResult.dispatch_group;
    return (
      <div className="max-w-lg mx-auto py-4 sm:py-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
          <div className="text-center space-y-2">
            <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-9 h-9" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
              Партии успешно приняты
            </h1>
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 space-y-1">
              <div className="font-mono font-extrabold text-lg text-emerald-900">
                {dg.group_code}
              </div>
              <div className="text-xs sm:text-sm font-semibold text-emerald-800">
                {dg.from_store_name} → {dg.to_store_name}
              </div>
              <div className="text-xs text-emerald-700">
                Принято позиций: {successResult.accepted_count}
              </div>
            </div>
          </div>

          <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
            {successResult.accepted_passports.map((p) => (
              <div
                key={p.id}
                className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-bold text-sm text-slate-900">
                      Партия № {p.passport_code}
                    </span>
                    {p.parent_passport_code && (
                      <span className="text-[11px] text-slate-500">
                        (из № {p.parent_passport_code})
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
                    onClick={() => printPassportLabel(p)}
                    className="h-9 px-2.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-semibold cursor-pointer"
                    title="Печать этикетки"
                  >
                    <Printer className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(`/passports/${encodeURIComponent(p.passport_code)}`)
                    }
                    className="h-9 px-2.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-semibold cursor-pointer"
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
              onClick={() => handlePrintAll(successResult.accepted_passports)}
              className="w-full h-12 rounded-xl bg-[#8B1D1D] hover:bg-[#701515] text-white font-bold text-base flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {printingAll ? (
                <RotateCw className="w-5 h-5 animate-spin" />
              ) : (
                <Printer className="w-5 h-5" />
              )}
              Печать всех этикеток ({successResult.accepted_passports.length})
            </button>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => navigate("/pending")}
                className="h-12 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold text-sm sm:text-base flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Inbox className="w-4 h-4" />К приемкам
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
  // FORM VIEW
  // =========================================================================
  return (
    <div className="max-w-2xl mx-auto space-y-4 pb-8">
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
            <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0" />
            <span>Приемка группы {groupMeta?.group_code || ""}</span>
          </h1>
          {groupMeta && (
            <p className="text-xs text-slate-500 mt-0.5 break-words">
              {groupMeta.from_store_name} → {groupMeta.to_store_name}
            </p>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
          <RotateCw className="w-6 h-6 animate-spin mx-auto mb-2 text-emerald-700" />
          Загрузка состава отправки...
        </div>
      ) : groupItems.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-3">
          <AlertCircle className="w-8 h-8 text-amber-500 mx-auto" />
          <div className="font-bold text-slate-900">В этой группе больше нет непринятых позиций</div>
          <button
            type="button"
            onClick={() => navigate("/pending")}
            className="h-11 px-5 rounded-xl bg-emerald-700 text-white font-semibold text-sm cursor-pointer"
          >
            Вернуться к «Ожидает принятия»
          </button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setErrorMessage(null);
            acceptMutation.mutate();
          }}
          className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-4 shadow-xs"
        >
          {errorMessage && (
            <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-3 rounded-xl text-sm flex items-start gap-2">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="space-y-3">
            {rows.map(({ passport, qty, state }, idx) => {
              const isPiece = (passport.unit_name || "").trim().toLowerCase() === "шт";
              const expected = Number(passport.current_qty);
              const val = parseFloat(qty.replace(",", "."));
              const invalid =
                Number.isNaN(val) || val <= 0 || (isPiece && !Number.isInteger(val));
              const stateChoices = STATE_OPTIONS.includes(state)
                ? STATE_OPTIONS
                : [state, ...STATE_OPTIONS];

              return (
                <div
                  key={passport.id}
                  className={cn(
                    "rounded-xl border p-3.5 space-y-2.5",
                    invalid ? "border-red-300 bg-red-50/40" : "border-slate-200 bg-slate-50/60"
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-bold text-sm text-slate-900">
                          Партия № {passport.passport_code}
                        </span>
                        {passport.parent_passport_code && (
                          <span className="text-[11px] text-slate-500">
                            (из № {passport.parent_passport_code})
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-medium text-slate-700 truncate mt-0.5">
                        {passport.product_name}
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-slate-500 shrink-0 tabular-nums">
                      Отправлено: {formatQty(expected, passport.unit_name)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-500 block">
                        Факт приемки ({passport.unit_name})
                      </label>
                      <input
                        type="number"
                        inputMode={isPiece ? "numeric" : "decimal"}
                        step={isPiece ? "1" : "any"}
                        min={isPiece ? "1" : "0.001"}
                        value={qty}
                        onKeyDown={isPiece ? blockNonIntegerKeys : undefined}
                        onChange={(e) => {
                          const v = e.target.value;
                          setRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, qty: v } : r))
                          );
                        }}
                        className="w-full h-11 px-3 bg-white border border-slate-300 rounded-xl font-bold text-base md:text-sm text-slate-900 focus:outline-none focus:border-emerald-700"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-500 block">
                        Состояние при приемке
                      </label>
                      <select
                        value={state}
                        onChange={(e) => {
                          const s = e.target.value;
                          setRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, state: s } : r))
                          );
                        }}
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
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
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
                className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-emerald-700"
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
                placeholder="Температура, состояние тары..."
                className="w-full h-11 px-3.5 bg-white border border-slate-300 rounded-xl text-base md:text-sm text-slate-800 focus:outline-none focus:border-emerald-700"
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
              disabled={acceptMutation.isPending || !rowsValid || !storageResponsible.trim()}
              className="h-12 px-6 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-base flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              {acceptMutation.isPending ? (
                <>
                  <RotateCw className="w-5 h-5 animate-spin" />
                  Приемка...
                </>
              ) : (
                <>
                  <ShieldCheck className="w-5 h-5" />
                  Принять всю группу ({rows.length})
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
