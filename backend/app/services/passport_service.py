"""
Декомпозированный фасад сервиса паспортов Pokiza MES/WMS.
Модули бизнес-логики вынесены в app.services.production:
- receipt_service: Первичная приемка сырья (SSP_RAW, корневые партии № 1, 2...)
- transfer_service: Отправка, частичное дробление (Lot Splitting) и Handshake-приемка
- processing_service: Обвалка, переработка сырья и выпуск ГП (Material Balance)
- stock_query_service: Запросы остатков, лента движений и дерево генеалогии (WITH RECURSIVE)
"""
from __future__ import annotations

from app.services.production.common import (
    calc_store_product_balance,
    compute_priority_hint,
    get_passport_by_code_or_id,
    get_passport_by_id,
    search_active_passports,
    search_passport,
    serialize_act,
    serialize_dispatch_group,
    serialize_event,
    serialize_passport,
)
from app.services.production.processing_service import process_boning, process_passport
from app.services.production.receipt_service import (
    check_batch_number_exists,
    create_initial_receipt,
    create_initial_receipt_batch,
    generate_next_root_code,
)
from app.services.production.stock_query_service import (
    get_genealogy_tree,
    get_movements_feed,
    get_store_passport_inventory_summary,
    get_stores_overview_summary,
    get_waybill_passport,
    list_all_passport_events,
)
from app.services.production.transfer_service import (
    accept_dispatch_group,
    accept_passport_receipt,
    accept_passport_receipt_batch,
    dispatch_by_product,
    dispatch_group,
    dispatch_passport,
    list_in_transit_passports,
)

# Псевдонимы внутренних методов для обратной совместимости
_serialize_event = serialize_event
_serialize_act = serialize_act
_calc_store_product_balance = calc_store_product_balance

__all__ = [
    "serialize_event",
    "serialize_act",
    "serialize_dispatch_group",
    "serialize_passport",
    "_serialize_event",
    "_serialize_act",
    "_calc_store_product_balance",
    "calc_store_product_balance",
    "compute_priority_hint",
    "get_passport_by_code_or_id",
    "get_passport_by_id",
    "search_passport",
    "search_active_passports",
    "generate_next_root_code",
    "check_batch_number_exists",
    "create_initial_receipt",
    "create_initial_receipt_batch",
    "dispatch_passport",
    "dispatch_by_product",
    "dispatch_group",
    "list_in_transit_passports",
    "accept_passport_receipt",
    "accept_passport_receipt_batch",
    "accept_dispatch_group",
    "process_passport",
    "process_boning",
    "get_stores_overview_summary",
    "get_store_passport_inventory_summary",
    "get_waybill_passport",
    "get_movements_feed",
    "get_genealogy_tree",
    "list_all_passport_events",
]
