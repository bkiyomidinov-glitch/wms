from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError, NotFoundError, PermissionDeniedError
from app.models.category import Category
from app.models.product import Product
from app.models.store import Store
from app.models.transaction import InventoryTransaction
from app.models.user import User
from app.schemas.store import StoreCreate, StoreUpdate
from app.services.audit_service import record_audit


async def list_stores(db: AsyncSession, *, include_inactive: bool = False, actor: User | None = None) -> list[Store]:
    stmt = select(Store).order_by(Store.name.asc())
    if not include_inactive:
        stmt = stmt.where(Store.is_active.is_(True))

    if actor and actor.role not in ("SUPER_ADMIN", "DIRECTOR"):
        from app.services.production.common import get_accessible_store_ids

        accessible_ids = get_accessible_store_ids(actor)
        if not accessible_ids:
            return []
        stmt = stmt.where(Store.id.in_(accessible_ids))

    result = await db.execute(stmt)
    return list(result.scalars().all())


async def get_store(db: AsyncSession, store_id: UUID) -> Store:
    result = await db.execute(select(Store).where(Store.id == store_id))
    store = result.scalar_one_or_none()
    if not store:
        raise NotFoundError("Склад не найден")
    return store


async def create_store(
    db: AsyncSession, *, actor: User, payload: StoreCreate, ip_address: str | None = None
) -> Store:
    if not actor.has_permission("can_manage_stores"):
        raise PermissionDeniedError("Недостаточно прав для создания склада (can_manage_stores)")

    existing = await db.execute(select(Store).where(Store.name == payload.name.strip()))
    if existing.scalar_one_or_none():
        raise ConflictError(f"Склад с названием «{payload.name}» уже существует")

    if payload.code and payload.code.strip():
        existing_code = await db.execute(select(Store).where(Store.code == payload.code.strip()))
        if existing_code.scalar_one_or_none():
            raise ConflictError(f"Склад с кодом «{payload.code}» уже существует")

    store = Store(
        name=payload.name.strip(),
        code=payload.code.strip() if payload.code else None,
        address=payload.address.strip() if payload.address else None,
        is_active=payload.is_active,
    )
    db.add(store)
    await db.flush()

    await record_audit(
        db,
        user_id=actor.id,
        action="STORE_CREATE",
        entity="store",
        entity_id=store.id,
        new_value={"name": store.name, "code": store.code, "address": store.address},
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(store)
    return store


async def update_store(
    db: AsyncSession,
    *,
    actor: User,
    store_id: UUID,
    payload: StoreUpdate,
    ip_address: str | None = None,
) -> Store:
    if not actor.has_permission("can_manage_stores"):
        raise PermissionDeniedError("Недостаточно прав для изменения склада (can_manage_stores)")

    store = await get_store(db, store_id)
    old_value = {
        "name": store.name,
        "code": store.code,
        "address": store.address,
        "is_active": store.is_active,
    }

    if payload.name is not None and payload.name.strip() != store.name:
        existing = await db.execute(select(Store).where(Store.name == payload.name.strip()))
        if existing.scalar_one_or_none():
            raise ConflictError(f"Склад с названием «{payload.name}» уже существует")
        store.name = payload.name.strip()

    if payload.code is not None:
        clean_code = payload.code.strip() or None
        if clean_code and clean_code != store.code:
            existing_code = await db.execute(select(Store).where(Store.code == clean_code))
            if existing_code.scalar_one_or_none():
                raise ConflictError(f"Склад с кодом «{payload.code}» уже существует")
        store.code = clean_code

    if payload.address is not None:
        store.address = payload.address.strip() or None

    if payload.is_active is not None:
        store.is_active = payload.is_active

    await record_audit(
        db,
        user_id=actor.id,
        action="STORE_UPDATE",
        entity="store",
        entity_id=store.id,
        old_value=old_value,
        new_value={
            "name": store.name,
            "code": store.code,
            "address": store.address,
            "is_active": store.is_active,
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(store)
    return store


async def delete_store(
    db: AsyncSession, *, actor: User, store_id: UUID, ip_address: str | None = None
) -> None:
    if not actor.has_permission("can_manage_stores"):
        raise PermissionDeniedError("Недостаточно прав для деактивации склада (can_manage_stores)")

    store = await get_store(db, store_id)
    store.is_active = False
    await record_audit(
        db,
        user_id=actor.id,
        action="STORE_DEACTIVATE",
        entity="store",
        entity_id=store.id,
        old_value={"name": store.name, "is_active": True},
        new_value={"name": store.name, "is_active": False},
        ip_address=ip_address,
    )
    await db.commit()


async def get_stores_inventory_summary(db: AsyncSession, *, actor: User) -> list[dict[str, Any]]:
    """Единая агрегация остатков доступных складов исключительно по активным паспортам партий."""
    from app.services.production.stock_query_service import get_stores_overview_summary
    return await get_stores_overview_summary(db, actor=actor)


async def list_store_movements(
    db: AsyncSession, *, limit: int = 500, actor: User | None = None
) -> list[dict[str, Any]]:
    """Единая лента движений партий исключительно из passport_events."""
    from app.services.production.stock_query_service import get_movements_feed
    return await get_movements_feed(db, limit=limit, actor=actor)


async def get_store_product_passports(
    db: AsyncSession, *, store_id: UUID, product_id: UUID, actor: User
) -> list[Any]:
    """
    Возвращает активные паспорта товара на складе, отсортированные от самой ранней к самой новой:
    1. production_date ASC
    2. arrived_at_store_at ASC
    3. passport_code ASC
    С флагом is_recommended_first: true у первой партии в рамках каждого состояния.
    """
    if not actor.has_store_access(store_id):
        raise PermissionDeniedError("Нет доступа к указанному складу")
    from sqlalchemy.orm import selectinload
    from app.domain.enums import PassportStatus
    from app.models.passport import Passport
    from app.models.product import Product
    from app.schemas.passport import EarlierPassportBrief, PassportRead, PriorityHintRead
    from app.services.production.common import serialize_passport

    stmt = (
        select(Passport)
        .where(
            Passport.current_store_id == store_id,
            Passport.product_id == product_id,
            Passport.status.in_([PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value]),
            Passport.current_qty > Decimal("0.000"),
        )
        .options(
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
            selectinload(Passport.pending_target_store),
            selectinload(Passport.created_by),
            selectinload(Passport.parent_passport),
            selectinload(Passport.events),
            selectinload(Passport.processing_act),
        )
        .order_by(
            Passport.production_date.asc(),
            Passport.arrived_at_store_at.asc(),
            Passport.passport_code.asc(),
        )
    )
    res = await db.execute(stmt)
    batches = list(res.scalars().all())

    earliest_by_state: dict[str, Passport] = {}
    for b in batches:
        st = b.current_state or "Базовое"
        if st not in earliest_by_state:
            earliest_by_state[st] = b

    results: list[PassportRead] = []
    for b in batches:
        st = b.current_state or "Базовое"
        earliest = earliest_by_state[st]
        if earliest.id == b.id:
            hint = PriorityHintRead(is_recommended_first=True, earlier_passport=None)
        else:
            earliest_prod = earliest.product
            unit = earliest_prod.base_unit.name if (earliest_prod and getattr(earliest_prod, "base_unit", None)) else "кг"
            arrived = getattr(earliest, "arrived_at_store_at", None) or earliest.created_at
            earlier_brief = EarlierPassportBrief(
                id=earliest.id,
                passport_code=earliest.passport_code,
                current_qty=earliest.current_qty,
                unit=unit,
                production_date=earliest.production_date,
                arrived_at=arrived,
                state=earliest.current_state,
            )
            hint = PriorityHintRead(is_recommended_first=False, earlier_passport=earlier_brief)

        results.append(serialize_passport(b, priority_hint=hint))

    return results
