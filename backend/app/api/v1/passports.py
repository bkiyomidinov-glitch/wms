from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, require_permission
from app.db.session import get_db
from app.core.exceptions import PermissionDeniedError
from app.models.user import User
from app.schemas.passport import (
    AcceptReceiptBatchCreate,
    AcceptReceiptBatchResult,
    BatchNumberCheckResult,
    BoningProcessCreate,
    DispatchByProductCreate,
    DispatchByProductResult,
    DispatchGroupAcceptCreate,
    DispatchGroupAcceptResult,
    DispatchGroupCreate,
    DispatchGroupResult,
    InitialReceiptBatchCreate,
    InitialReceiptBatchResult,
    InitialReceiptCreate,
    PassportAcceptReceiptCreate,
    PassportDispatchCreate,
    PassportDispatchResult,
    PassportEventRead,
    PassportGenealogyTree,
    PassportProcessCreate,
    PassportRead,
    StorePassportInventorySummary,
    WaybillPassportRead,
)
from app.services import passport_service

router = APIRouter(prefix="/passports", tags=["MES/WMS Cell Passports"])


@router.post("/initial-receipt", response_model=PassportRead, status_code=status.HTTP_201_CREATED)
async def create_initial_receipt(
    payload: InitialReceiptCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> PassportRead:
    """Прямая приемка новой партии товара на доступный склад."""
    return await passport_service.create_initial_receipt(db, actor=current_user, data=payload)


@router.post(
    "/initial-receipt-batch",
    response_model=InitialReceiptBatchResult,
    status_code=status.HTTP_201_CREATED,
)
async def create_initial_receipt_batch(
    payload: InitialReceiptBatchCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> InitialReceiptBatchResult:
    """Многопозиционная прямая приемка нескольких товаров от поставщика одним запросом."""
    return await passport_service.create_initial_receipt_batch(db, actor=current_user, data=payload)


@router.post("/accept-receipt-batch", response_model=AcceptReceiptBatchResult)
async def accept_passport_receipt_batch_endpoint(
    payload: AcceptReceiptBatchCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> AcceptReceiptBatchResult:
    """Многопозиционная приемка выбранных входящих партий одним запросом."""
    return await passport_service.accept_passport_receipt_batch(
        db, actor=current_user, data=payload
    )


@router.post("/dispatch-by-product", response_model=DispatchByProductResult)
async def dispatch_by_product(
    payload: DispatchByProductCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> DispatchByProductResult:
    """Отправка суммарного остатка товара со склада за 1 запрос с автосписанием ранних партий."""
    return await passport_service.dispatch_by_product(db, actor=current_user, data=payload)


@router.post("/dispatch-group", response_model=DispatchGroupResult)
async def dispatch_group_endpoint(
    payload: DispatchGroupCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> DispatchGroupResult:
    """Многопозиционная отправка выбранных партий одним запросом на целевой склад."""
    return await passport_service.dispatch_group(db, actor=current_user, data=payload)


@router.post("/dispatch-groups/{group_id}/accept", response_model=DispatchGroupAcceptResult)
async def accept_dispatch_group_endpoint(
    group_id: uuid.UUID,
    payload: DispatchGroupAcceptCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> DispatchGroupAcceptResult:
    """Приемка сгруппированного отправления (принять все или выбранные позиции группы)."""
    return await passport_service.accept_dispatch_group(
        db, actor=current_user, group_id=group_id, data=payload
    )


@router.post("/{passport_id}/dispatch", response_model=PassportDispatchResult)
async def dispatch_passport(
    passport_id: uuid.UUID,
    payload: PassportDispatchCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> PassportDispatchResult:
    """Отправка ячейки со склада / частичное дробление партии (Lot Splitting)."""
    return await passport_service.dispatch_passport(
        db, actor=current_user, passport_id=passport_id, data=payload
    )


@router.post("/{passport_id}/accept-receipt", response_model=PassportRead)
async def accept_passport_receipt(
    passport_id: uuid.UUID,
    payload: PassportAcceptReceiptCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> PassportRead:
    """Приемка ячейки на целевом складе / цехе (Handshake confirmation)."""
    return await passport_service.accept_passport_receipt(
        db, actor=current_user, passport_id=passport_id, data=payload
    )


@router.post("/{identifier}/process", response_model=dict[str, Any])
async def process_passport_endpoint(
    identifier: str,
    payload: PassportProcessCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Универсальная переработка партии (1 -> N на любую глубину) с ручным вводом потерь и контролем баланса."""
    return await passport_service.process_passport(
        db, actor=current_user, source_passport_id=identifier, data=payload
    )


@router.post("/{identifier}/boning", response_model=dict[str, Any])
async def process_boning(
    identifier: str,
    payload: BoningProcessCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Совместимый маршрут переработки сырья с расчетом материального баланса потерь."""
    return await passport_service.process_passport(
        db, actor=current_user, source_passport_id=identifier, data=payload
    )


@router.get("/waybill-passport", response_model=WaybillPassportRead)
async def get_waybill_passport_endpoint(
    batch_number: str = Query(..., min_length=1),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> WaybillPassportRead:
    """Паспорт накладной: все партии, суммарные остатки и история операций с учетом изоляции складов."""
    return await passport_service.get_waybill_passport(
        db, actor=current_user, batch_number=batch_number
    )


@router.get("/check-batch-number", response_model=BatchNumberCheckResult)
async def check_batch_number_endpoint(
    batch_number: str = Query(..., min_length=1),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BatchNumberCheckResult:
    """Проверка существования номера накладной/партии в БД перед приемкой."""
    return await passport_service.check_batch_number_exists(
        db, actor=current_user, batch_number=batch_number
    )


@router.get("/search-active", response_model=list[PassportRead])
async def search_active_passports_endpoint(
    store_id: uuid.UUID = Query(...),
    q: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[PassportRead]:
    """Поиск похожих активных партий склада с приоритетом точного совпадения и ветки дочерних."""
    passports = await passport_service.search_active_passports(
        db, store_id=store_id, actor=current_user, q=q, limit=limit
    )
    return [passport_service.serialize_passport(p) for p in passports]


@router.get("/search", response_model=list[PassportRead])
async def search_passports(
    q: str = Query(..., min_length=1),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[PassportRead]:
    """Поиск паспорта по коду (1, 1.1-1), QR (PKZ:1) или штрихкоду/названию товара с учетом изоляции складов."""
    passports = await passport_service.search_passport(db, query=q, actor=current_user)
    results: list[PassportRead] = []
    for p in passports:
        hint = await passport_service.compute_priority_hint(db, p)
        results.append(passport_service.serialize_passport(p, priority_hint=hint))
    return results


@router.get("/in-transit", response_model=list[PassportRead])
@router.get("/pending-receipts", response_model=list[PassportRead])
async def list_in_transit(
    store_id: uuid.UUID | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[PassportRead]:
    """Список ячеек, находящихся в пути и ожидающих приемки на складе (с жесткой адресностью)."""
    return await passport_service.list_in_transit_passports(db, store_id=store_id, actor=current_user)


@router.get("/store/{store_id}/summary", response_model=StorePassportInventorySummary)
async def get_store_passport_summary(
    store_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_permission("can_view_stock", allow_director=True)),
) -> StorePassportInventorySummary:
    """Агрегированные остатки склада по активным паспортам (например СГП 30 + 60 = 90 кг)."""
    if not current_user.has_store_access(store_id):
        raise PermissionDeniedError("Нет доступа к указанному складу")
    return await passport_service.get_store_passport_inventory_summary(db, store_id=store_id)


@router.get("/events", response_model=list[PassportEventRead])
async def list_all_events(
    store_id: uuid.UUID | None = Query(default=None),
    limit: int = Query(default=250, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_permission("can_view_movements", allow_director=True)),
) -> list[PassportEventRead]:
    """Список всех событий движения партий (хронология)."""
    return await passport_service.list_all_passport_events(
        db, store_id=store_id, limit=limit, actor=current_user
    )


@router.get("/movements-feed", response_model=list[dict[str, Any]])
async def get_movements_feed_endpoint(
    store_id: uuid.UUID | None = Query(default=None),
    limit: int = Query(default=500, ge=1, le=5000),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_permission("can_view_movements", allow_director=True)),
) -> list[dict[str, Any]]:
    """Единая лента движений партий с историческими снимками остатков до и после операции."""
    return await passport_service.get_movements_feed(
        db, store_id=store_id, limit=limit, actor=current_user
    )


@router.get("/{identifier}/genealogy", response_model=PassportGenealogyTree)
async def get_genealogy(
    identifier: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> PassportGenealogyTree:
    """Двунаправленная прослеживаемость партии (предки, акты переработки, потомки)."""
    return await passport_service.get_genealogy_tree(db, passport_id=identifier)


@router.get("/{identifier}", response_model=PassportRead)
async def get_passport(
    identifier: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> PassportRead:
    """Получение полных данных паспорта ячейки по UUID или коду (1, 2.1) со всеми 10 полями, подсказкой очередности и хронологией."""
    p = await passport_service.get_passport_by_code_or_id(db, identifier=identifier)
    hint = await passport_service.compute_priority_hint(db, p)
    return passport_service.serialize_passport(p, priority_hint=hint)
