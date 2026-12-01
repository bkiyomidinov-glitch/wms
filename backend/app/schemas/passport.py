from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class EarlierPassportBrief(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    passport_code: str
    current_qty: Decimal
    unit: str
    production_date: date
    arrived_at: datetime
    state: str


class PriorityHintRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    is_recommended_first: bool
    earlier_passport: EarlierPassportBrief | None = None


class PassportEventRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    passport_id: uuid.UUID
    dispatch_group_id: uuid.UUID | None = None
    event_type: str
    state_snapshot: str
    product_type_snapshot: str
    product_name_snapshot: str
    barcode_qr_snapshot: str
    qty_snapshot: Decimal
    qty_delta: Decimal
    batch_number_snapshot: str
    production_date_snapshot: date
    storage_responsible_snapshot: str
    registered_at: datetime
    operator_id: uuid.UUID | None = None
    operator_name_snapshot: str
    to_location_name: str
    to_store_id: uuid.UUID | None = None
    from_location_name: str
    from_store_id: uuid.UUID | None = None
    balance_before_store: Decimal
    balance_after_store: Decimal
    fifo_bypassed: bool = False
    recommended_passport_code: str | None = None
    state_changed_from: str | None = None
    notes: str | None = None
    custom_attributes: dict[str, Any] = Field(default_factory=dict)


class ProcessingActRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    act_code: str
    source_passport_id: uuid.UUID
    source_passport_code: str | None = None
    source_product_name: str | None = None
    store_id: uuid.UUID
    store_name: str | None = None
    target_store_id: uuid.UUID
    target_store_name: str | None = None
    performed_by_id: uuid.UUID
    performed_by_name: str | None = None
    performed_at: datetime
    input_qty: Decimal
    output_qty: Decimal
    loss_qty: Decimal
    loss_percent: Decimal
    loss_reason: str | None = None
    notes: str | None = None
    created_at: datetime


class DispatchGroupBrief(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    group_code: str
    from_store_id: uuid.UUID
    from_store_name: str
    to_store_id: uuid.UUID
    to_store_name: str
    sent_by_name: str
    status: str
    comment: str | None = None
    created_at: datetime
    total_items: int
    pending_items: int


class PassportRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    passport_code: str
    lineage_path: str = ""
    qr_payload: str
    root_passport_id: uuid.UUID | None = None
    parent_passport_id: uuid.UUID | None = None
    parent_passport_code: str | None = None
    processing_act_id: uuid.UUID | None = None
    dispatch_group_id: uuid.UUID | None = None
    dispatch_group: DispatchGroupBrief | None = None
    child_seq: int = 0
    product_id: uuid.UUID
    product_name: str
    product_barcode: str
    product_sku: str
    unit_name: str
    batch_number: str
    production_date: date
    current_state: str
    current_product_type: str
    initial_qty: Decimal = Decimal("0.000")
    current_qty: Decimal
    current_store_id: uuid.UUID
    current_store_name: str
    current_store_type: str
    pending_target_store_id: uuid.UUID | None = None
    pending_target_store_name: str | None = None
    current_storage_responsible: str
    status: str
    custom_attributes: dict[str, Any] = Field(default_factory=dict)
    created_by_operator_id: uuid.UUID | None = None
    created_by_operator_name: str | None = None
    arrived_at_store_at: datetime | None = None
    is_recommended_first: bool = False
    priority_hint: PriorityHintRead | None = None
    created_at: datetime
    updated_at: datetime
    events: list[PassportEventRead] = Field(default_factory=list)
    processing_act: ProcessingActRead | None = None


class InitialReceiptCreate(BaseModel):
    product_id: uuid.UUID
    store_id: uuid.UUID
    qty: Decimal = Field(..., gt=0)
    state: str = Field(default="Охлажденное", min_length=1)
    initial_state: str | None = None
    product_type: str = Field(default="Сырье пром.", min_length=1)
    initial_product_type: str | None = None
    batch_number: str = Field(..., min_length=1)
    production_date: date
    expiry_date: date | None = None
    storage_responsible: str = Field(..., min_length=1)
    from_location_name: str = Field(default="Поставщик сырья", min_length=1)
    custom_attributes: dict[str, Any] = Field(default_factory=dict)
    notes: str | None = None

    @model_validator(mode="after")
    def populate_state_and_type(self) -> "InitialReceiptCreate":
        if self.initial_state:
            self.state = self.initial_state
        if self.initial_product_type:
            self.product_type = self.initial_product_type
        return self


class PassportDispatchCreate(BaseModel):
    target_store_id: uuid.UUID
    state_at_dispatch: str = Field(..., min_length=1)
    send_qty: Decimal | None = None
    actual_qty_at_dispatch: Decimal | None = None
    storage_responsible: str = Field(..., min_length=1)
    notes: str | None = None
    custom_attributes: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_quantity(self) -> "PassportDispatchCreate":
        qty = self.send_qty or self.actual_qty_at_dispatch
        if not qty or qty <= Decimal("0"):
            raise ValueError("Количество для отправки должно быть больше 0")
        self.send_qty = qty
        self.actual_qty_at_dispatch = qty
        return self


class PassportDispatchResult(BaseModel):
    parent_passport: PassportRead | None = None
    dispatched_passport: PassportRead
    split_occurred: bool
    remaining_qty_in_parent: Decimal | None = None


class DispatchByProductCreate(BaseModel):
    product_id: uuid.UUID
    source_store_id: uuid.UUID
    target_store_id: uuid.UUID | None = None
    to_location_name: str | None = None
    is_external_shipment: bool = False
    send_qty: Decimal | None = None
    actual_qty_at_dispatch: Decimal | None = None
    source_state: str | None = None
    state_at_dispatch: str = Field(..., min_length=1)
    storage_responsible: str = Field(..., min_length=1)
    notes: str | None = None
    custom_attributes: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_payload(self) -> "DispatchByProductCreate":
        qty = self.send_qty if self.send_qty is not None else self.actual_qty_at_dispatch
        if not qty or qty <= Decimal("0"):
            raise ValueError("Количество для отправки должно быть больше 0")
        self.send_qty = qty
        self.actual_qty_at_dispatch = qty
        if not self.target_store_id and not self.is_external_shipment and not (self.to_location_name and self.to_location_name.strip()):
            raise ValueError("Укажите целевой склад или получателя отгрузки")
        return self


class ConsumedBatchBrief(BaseModel):
    passport_id: uuid.UUID
    passport_code: str
    taken_qty: Decimal
    remaining_qty: Decimal
    status: str


class DispatchByProductResult(BaseModel):
    dispatched_passport: PassportRead
    source_batches: list[ConsumedBatchBrief] = Field(default_factory=list)
    balance_before_store: Decimal
    balance_after_store: Decimal
    split_occurred: bool


class DispatchGroupItemInput(BaseModel):
    passport_code: str = Field(..., min_length=1)
    qty: Decimal = Field(..., gt=0)
    state: str | None = None


class DispatchGroupCreate(BaseModel):
    from_store_id: uuid.UUID
    to_store_id: uuid.UUID
    storage_responsible: str = Field(..., min_length=1)
    comment: str | None = None
    items: list[DispatchGroupItemInput] = Field(..., min_length=1)


class DispatchGroupResult(BaseModel):
    dispatch_group: DispatchGroupBrief | None = None
    dispatched_passports: list[PassportRead] = Field(default_factory=list)
    total_items: int
    total_qty: Decimal


class DispatchGroupAcceptItem(BaseModel):
    passport_id: uuid.UUID
    actual_qty: Decimal = Field(..., gt=0)
    state: str | None = None

    @model_validator(mode="before")
    @classmethod
    def normalize_aliases(cls, data: Any) -> Any:
        if isinstance(data, dict):
            normalized = dict(data)
            if "actual_qty" not in normalized and "actual_qty_at_receipt" in normalized:
                normalized["actual_qty"] = normalized["actual_qty_at_receipt"]
            if "state" not in normalized and "state_at_receipt" in normalized:
                normalized["state"] = normalized["state_at_receipt"]
            return normalized
        return data


class DispatchGroupAcceptCreate(BaseModel):
    storage_responsible: str = Field(..., min_length=1)
    notes: str | None = None
    items: list[DispatchGroupAcceptItem] = Field(default_factory=list)


class DispatchGroupAcceptResult(BaseModel):
    dispatch_group: DispatchGroupBrief
    accepted_passports: list[PassportRead] = Field(default_factory=list)
    accepted_count: int


class PassportAcceptReceiptCreate(BaseModel):
    state_at_receipt: str = Field(..., min_length=1)
    actual_qty_at_receipt: Decimal = Field(..., gt=0)
    storage_responsible: str = Field(..., min_length=1)
    notes: str | None = None
    custom_attributes: dict[str, Any] = Field(default_factory=dict)


class InitialReceiptBatchItemInput(BaseModel):
    product_id: uuid.UUID
    qty: Decimal = Field(..., gt=0)
    state: str = Field(default="Охлажденное", min_length=1)
    product_type: str | None = None
    batch_number: str | None = None
    production_date: date | None = None
    custom_attributes: dict[str, Any] = Field(default_factory=dict)


class InitialReceiptBatchCreate(BaseModel):
    store_id: uuid.UUID
    from_location_name: str = Field(default="Поставщик сырья", min_length=1)
    batch_number: str = Field(..., min_length=1)
    production_date: date
    storage_responsible: str = Field(..., min_length=1)
    notes: str | None = None
    items: list[InitialReceiptBatchItemInput] = Field(..., min_length=1)


class InitialReceiptBatchResult(BaseModel):
    received_passports: list[PassportRead] = Field(default_factory=list)
    total_items: int


class AcceptReceiptBatchItemInput(BaseModel):
    passport_id: uuid.UUID
    actual_qty_at_receipt: Decimal = Field(..., gt=0)
    state_at_receipt: str = Field(..., min_length=1)
    custom_attributes: dict[str, Any] = Field(default_factory=dict)


class AcceptReceiptBatchCreate(BaseModel):
    storage_responsible: str = Field(..., min_length=1)
    notes: str | None = None
    items: list[AcceptReceiptBatchItemInput] = Field(..., min_length=1)


class AcceptReceiptBatchResult(BaseModel):
    accepted_passports: list[PassportRead] = Field(default_factory=list)
    accepted_count: int


class BatchNumberCheckResult(BaseModel):
    exists: bool
    batch_number: str
    exact_matches_count: int = 0
    active_matches_count: int = 0
    stores: list[str] = Field(default_factory=list)
    products: list[str] = Field(default_factory=list)
    latest_production_date: date | None = None


class WaybillStoreBrief(BaseModel):
    store_id: uuid.UUID
    store_name: str
    store_type: str
    active_count: int = 0


class WaybillPassportRead(BaseModel):
    batch_number: str
    qr_payload: str
    total_passports: int
    active_passports: int
    in_transit_passports: int
    totals_by_unit: dict[str, Decimal] = Field(default_factory=dict)
    stores: list[WaybillStoreBrief] = Field(default_factory=list)
    suppliers: list[str] = Field(default_factory=list)
    states: list[str] = Field(default_factory=list)
    responsibles: list[str] = Field(default_factory=list)
    production_dates: list[date] = Field(default_factory=list)
    passports: list[PassportRead] = Field(default_factory=list)
    events: list[PassportEventRead] = Field(default_factory=list)


class ProcessOutputItem(BaseModel):
    product_id: uuid.UUID
    qty: Decimal = Field(..., gt=0)
    state: str = Field(..., min_length=1)
    product_type: str | None = None
    target_store_id: uuid.UUID | None = None
    batch_number: str | None = None
    production_date: date | None = None
    custom_attributes: dict[str, Any] = Field(default_factory=dict)


class PassportProcessCreate(BaseModel):
    input_qty: Decimal | None = None
    outputs: list[ProcessOutputItem] = Field(..., min_length=1)
    loss_qty: Decimal = Field(..., ge=0)
    loss_reason: str | None = None
    storage_responsible: str = Field(..., min_length=1)
    mode: Literal["KEEP_ON_STORE", "PROCESS_AND_DISPATCH"] = "KEEP_ON_STORE"
    target_store_id: uuid.UUID | None = None
    default_target_store_id: uuid.UUID | None = None
    production_date: date | None = None
    batch_number: str | None = None
    direct_receive: bool = False
    notes: str | None = None

    @model_validator(mode="before")
    @classmethod
    def normalize_aliases(cls, data: Any) -> Any:
        if isinstance(data, dict):
            normalized = dict(data)
            if "outputs" not in normalized and "output_items" in normalized:
                normalized["outputs"] = normalized["output_items"]
            if "default_target_store_id" not in normalized and "target_store_id" in normalized:
                normalized["default_target_store_id"] = normalized["target_store_id"]
            return normalized
        return data


# Обратная совместимость имен схем для переработки
BoningOutputItem = ProcessOutputItem
BoningProcessCreate = PassportProcessCreate


class PassportGenealogyNode(BaseModel):
    id: uuid.UUID
    passport_code: str
    lineage_path: str
    qr_payload: str
    product_name: str
    unit_name: str
    initial_qty: Decimal
    current_qty: Decimal
    current_state: str
    current_product_type: str
    current_store_name: str
    current_store_type: str
    status: str
    processing_act: ProcessingActRead | None = None
    children: list["PassportGenealogyNode"] = Field(default_factory=list)


class PassportGenealogyTree(BaseModel):
    current: PassportRead
    processing_act: ProcessingActRead | None = None
    acts: list[ProcessingActRead] = Field(default_factory=list)
    tree_root: PassportGenealogyNode | None = None
    ancestors: list[PassportRead] = Field(default_factory=list)
    descendants: list[PassportRead] = Field(default_factory=list)


class StorePassportAggregatedProduct(BaseModel):
    product_id: uuid.UUID
    product_name: str
    barcode: str
    sku: str
    unit_name: str
    total_qty: Decimal
    passports_count: int
    by_state: dict[str, Decimal] = Field(default_factory=dict)
    by_product_type: dict[str, Decimal] = Field(default_factory=dict)
    passports: list[PassportRead] = Field(default_factory=list)


class StorePassportInventorySummary(BaseModel):
    store_id: uuid.UUID
    store_name: str
    store_code: str | None = None
    store_type: str
    total_stock: Decimal
    products_count: int
    passports_count: int
    in_transit_incoming_count: int
    products: list[StorePassportAggregatedProduct] = Field(default_factory=list)
