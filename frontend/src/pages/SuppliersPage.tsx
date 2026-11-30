import React, { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Search,
  Trash2,
  Truck,
  User,
  X,
} from "lucide-react";
import { PaginationControls } from "@/components/common/PaginationControls";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiRequest, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Supplier } from "@/types/api";

export function SuppliersPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 15;
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [contactPerson, setContactPerson] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);

  const { data: suppliers = [], isLoading } = useQuery<Supplier[]>({
    queryKey: ["suppliers", "list"],
    queryFn: () => apiRequest<Supplier[]>("/api/v1/suppliers?include_inactive=true"),
  });

  const filteredSuppliers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.code && s.code.toLowerCase().includes(q)) ||
        (s.contact_person && s.contact_person.toLowerCase().includes(q)) ||
        (s.phone && s.phone.toLowerCase().includes(q))
    );
  }, [suppliers, search]);

  const paginatedSuppliers = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredSuppliers.slice(start, start + pageSize);
  }, [filteredSuppliers, page]);

  const canManage =
    user?.role === "SUPER_ADMIN" ||
    user?.role === "DIRECTOR" ||
    Boolean(user?.permissions?.can_manage_stores) ||
    Boolean(user?.permissions?.can_manage_products);

  const handleOpenCreateModal = () => {
    setEditingSupplier(null);
    setName("");
    setCode("");
    setContactPerson("");
    setPhone("");
    setAddress("");
    setNotes("");
    setIsActive(true);
    setFormError(null);
    setModalOpen(true);
  };

  const handleOpenEditModal = (sup: Supplier) => {
    setEditingSupplier(sup);
    setName(sup.name);
    setCode(sup.code || "");
    setContactPerson(sup.contact_person || "");
    setPhone(sup.phone || "");
    setAddress(sup.address || "");
    setNotes(sup.notes || "");
    setIsActive(sup.is_active);
    setFormError(null);
    setModalOpen(true);
  };

  const saveMutation = useMutation({
    mutationFn: async (payload: Partial<Supplier>) => {
      if (editingSupplier) {
        return apiRequest<Supplier>(`/api/v1/suppliers/${editingSupplier.id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
      }
      return apiRequest<Supplier>("/api/v1/suppliers", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["suppliers"] });
      setModalOpen(false);
    },
    onError: (err) => {
      setFormError(
        err instanceof ApiError ? err.message : "Ошибка сохранения поставщика"
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (supplierId: string) => {
      return apiRequest(`/api/v1/suppliers/${supplierId}`, {
        method: "DELETE",
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["suppliers"] });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError("Укажите наименование поставщика");
      return;
    }
    saveMutation.mutate({
      name: name.trim(),
      code: code.trim() || null,
      contact_person: contactPerson.trim() || null,
      phone: phone.trim() || null,
      address: address.trim() || null,
      notes: notes.trim() || null,
      is_active: isActive,
    });
  };

  return (
    <div className="space-y-5 max-w-6xl mx-auto pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 border-b border-slate-200/80 pb-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 flex items-center gap-2">
            <Truck className="h-5 w-5 text-[#8B1D1D]" strokeWidth={1.6} />
            Поставщики
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Справочник контрагентов и поставщиков сырья для приемки в терминале
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              className="h-11 sm:h-9 pl-9 border-slate-200 text-base md:text-sm"
              placeholder="Поиск поставщика..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>

          {canManage && (
            <Button
              type="button"
              onClick={handleOpenCreateModal}
              className="h-11 sm:h-9 w-full sm:w-auto px-4 rounded-xl sm:rounded-lg bg-[#8B1D1D] hover:bg-[#701717] text-white text-xs font-medium shadow-2xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <Plus className="h-4 w-4" />
              <span>Добавить поставщика</span>
            </Button>
          )}
        </div>
      </div>

      {/* Mobile Cards (< 768px) */}
      <div className="md:hidden bg-white border border-slate-200/80 rounded-2xl shadow-xs divide-y divide-slate-100 overflow-hidden">
        {isLoading ? (
          <div className="p-8 text-center text-xs text-slate-400">
            Загрузка справочника поставщиков...
          </div>
        ) : filteredSuppliers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Поставщики не найдены
          </div>
        ) : (
          paginatedSuppliers.map((sup) => (
            <div key={sup.id} className="p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    {sup.code && (
                      <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600">
                        {sup.code}
                      </span>
                    )}
                    <span className="text-sm font-bold text-slate-900 break-words">
                      {sup.name}
                    </span>
                  </div>
                  {(sup.contact_person || sup.phone) && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 mt-1">
                      {sup.contact_person && (
                        <span className="inline-flex items-center gap-1">
                          <User className="h-3.5 w-3.5 text-slate-400" />
                          {sup.contact_person}
                        </span>
                      )}
                      {sup.phone && (
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Phone className="h-3.5 w-3.5 text-slate-400" />
                          {sup.phone}
                        </span>
                      )}
                    </div>
                  )}
                  {sup.address && (
                    <div className="flex items-center gap-1.5 text-xs text-slate-500 mt-1">
                      <MapPin className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      <span className="break-words">{sup.address}</span>
                    </div>
                  )}
                </div>

                {sup.is_active ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                    Активен
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200 shrink-0">
                    Отключен
                  </span>
                )}
              </div>

              {canManage && (
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => handleOpenEditModal(sup)}
                    className="h-9 px-3 rounded-lg bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Изменить
                  </button>
                  {sup.is_active && (
                    <button
                      type="button"
                      onClick={() => {
                        if (confirm(`Отключить поставщика «${sup.name}»?`)) {
                          deleteMutation.mutate(sup.id);
                        }
                      }}
                      className="h-9 px-3 rounded-lg bg-red-50 border border-red-200 text-[#8B1D1D] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Desktop Directory Table (>= 768px) */}
      <div className="hidden md:block bg-white border border-slate-200/80 rounded-xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-slate-50/80 hover:bg-slate-50/80 border-b border-slate-200/80">
                <TableHead className="w-[110px] text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Код
                </TableHead>
                <TableHead className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Поставщик
                </TableHead>
                <TableHead className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Контакт / Телефон
                </TableHead>
                <TableHead className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Адрес
                </TableHead>
                <TableHead className="w-[120px] text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Статус
                </TableHead>
                {canManage && (
                  <TableHead className="w-[110px] text-right text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Действия
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell
                    colSpan={canManage ? 6 : 5}
                    className="text-center py-12 text-xs text-slate-400"
                  >
                    Загрузка справочника поставщиков...
                  </TableCell>
                </TableRow>
              ) : filteredSuppliers.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={canManage ? 6 : 5}
                    className="text-center py-12 text-xs text-slate-500"
                  >
                    <Truck className="mx-auto h-7 w-7 text-slate-300 mb-2" strokeWidth={1.5} />
                    Поставщики ещё не добавлены
                  </TableCell>
                </TableRow>
              ) : (
                paginatedSuppliers.map((sup) => (
                  <TableRow
                    key={sup.id}
                    className="border-b border-slate-100 hover:bg-slate-50/70 transition-colors"
                  >
                    <TableCell className="font-mono text-xs font-semibold text-slate-600">
                      <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200/80">
                        {sup.code || "—"}
                      </span>
                    </TableCell>
                    <TableCell className="text-sm font-semibold text-slate-900">
                      <div>{sup.name}</div>
                      {sup.notes && (
                        <div className="text-[11px] font-normal text-slate-400 mt-0.5">
                          {sup.notes}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-slate-600">
                      <div className="space-y-0.5">
                        {sup.contact_person && (
                          <div className="font-medium text-slate-800">{sup.contact_person}</div>
                        )}
                        {sup.phone && (
                          <div className="font-mono text-slate-500">{sup.phone}</div>
                        )}
                        {!sup.contact_person && !sup.phone && (
                          <span className="text-slate-400">—</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs text-slate-600">
                      {sup.address || "—"}
                    </TableCell>
                    <TableCell>
                      {sup.is_active ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Активен
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                          Отключен
                        </span>
                      )}
                    </TableCell>
                    {canManage && (
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => handleOpenEditModal(sup)}
                            className="p-1.5 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
                            title="Редактировать поставщика"
                          >
                            <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                          {sup.is_active && (
                            <button
                              type="button"
                              onClick={() => {
                                if (confirm(`Отключить поставщика «${sup.name}»?`)) {
                                  deleteMutation.mutate(sup.id);
                                }
                              }}
                              className="p-1.5 text-slate-400 hover:text-[#8B1D1D] hover:bg-red-50 rounded-md transition-colors cursor-pointer"
                              title="Отключить поставщика"
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                            </button>
                          )}
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      {filteredSuppliers.length > pageSize && (
        <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden shadow-2xs">
          <PaginationControls
            currentPage={page}
            totalItems={filteredSuppliers.length}
            pageSize={pageSize}
            onPageChange={setPage}
            itemName="поставщиков"
          />
        </div>
      )}

      {/* Create / Edit Modal */}
      {modalOpen &&
        createPortal(
          <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4">
            <div className="bg-white w-full max-w-lg rounded-xl border border-slate-200 shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-red-50 text-[#8B1D1D] flex items-center justify-center">
                    <Truck className="h-4 w-4" strokeWidth={1.6} />
                  </div>
                  <h3 className="text-base font-bold text-slate-900">
                    {editingSupplier ? "Редактировать поставщика" : "Новый поставщик"}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="text-slate-400 hover:text-slate-600 rounded-lg p-1 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form
                id="supplier-modal-form"
                onSubmit={handleSubmit}
                className="p-6 overflow-y-auto space-y-4 flex-1"
              >
                {formError && (
                  <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="sup-name" className="text-xs font-semibold text-slate-700">
                    Наименование поставщика <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="sup-name"
                    placeholder="Например: Фермерское хозяйство «Бахор»"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="h-11 sm:h-10 text-base md:text-sm border-slate-200 focus-visible:ring-[#8B1D1D]"
                    required
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="sup-code" className="text-xs font-semibold text-slate-700">
                      Код / Артикул
                    </Label>
                    <Input
                      id="sup-code"
                      placeholder="Например: SUP-04"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      className="h-11 sm:h-10 text-base md:text-sm border-slate-200 focus-visible:ring-[#8B1D1D]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="sup-phone" className="text-xs font-semibold text-slate-700">
                      Телефон
                    </Label>
                    <Input
                      id="sup-phone"
                      placeholder="+992 ..."
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="h-11 sm:h-10 text-base md:text-sm border-slate-200 focus-visible:ring-[#8B1D1D]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="sup-contact" className="text-xs font-semibold text-slate-700">
                    Контактное лицо
                  </Label>
                  <Input
                    id="sup-contact"
                    placeholder="ФИО представителя"
                    value={contactPerson}
                    onChange={(e) => setContactPerson(e.target.value)}
                    className="h-11 sm:h-10 text-base md:text-sm border-slate-200 focus-visible:ring-[#8B1D1D]"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="sup-address" className="text-xs font-semibold text-slate-700">
                    Адрес
                  </Label>
                  <Input
                    id="sup-address"
                    placeholder="Город, район..."
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="h-11 sm:h-10 text-base md:text-sm border-slate-200 focus-visible:ring-[#8B1D1D]"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="sup-notes" className="text-xs font-semibold text-slate-700">
                    Примечание
                  </Label>
                  <Input
                    id="sup-notes"
                    placeholder="Условия поставки, договор..."
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="h-11 sm:h-10 text-base md:text-sm border-slate-200 focus-visible:ring-[#8B1D1D]"
                  />
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                  <div>
                    <div className="text-sm font-medium text-slate-800">Активный поставщик</div>
                    <div className="text-xs text-slate-500">Отображается в списке при приемке</div>
                  </div>
                  <Switch checked={isActive} onCheckedChange={setIsActive} />
                </div>
              </form>

              <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3 shrink-0">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setModalOpen(false)}
                  className="border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Отмена
                </Button>
                <Button
                  type="submit"
                  form="supplier-modal-form"
                  disabled={saveMutation.isPending}
                  className="bg-[#8B1D1D] hover:bg-[#701717] text-white px-5 cursor-pointer shadow-xs"
                >
                  {saveMutation.isPending ? "Сохранение..." : "Сохранить поставщика"}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
