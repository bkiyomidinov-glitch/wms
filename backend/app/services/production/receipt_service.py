from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import (
    DomainValidationError,
    NotFoundError,
    PermissionDeniedError,
)
from app.domain.enums import PassportEventType, PassportStatus, StoreType
from app.models.passport import Passport, PassportEvent
from app.models.product import Product
from app.models.store import Store
from app.models.user import User
from app.schemas.passport import (
    BatchNumberCheckResult,
    InitialReceiptBatchCreate,
    InitialReceiptBatchResult,
    InitialReceiptCreate,
    PassportRead,
)
from app.services.production.common import (
    calc_store_product_balance,
    fmt_qty,
    get_passport_by_id,
    serialize_passport,
    validate_product_configured_attributes,
)


async def generate_next_root_code(db: AsyncSession) -> str:
    """Генерирует следующий глобальный корневой номер (1, 2, 3...)."""
    res = await db.execute(
        select(Passport.passport_code).where(Passport.parent_passport_id.is_(None))
    )
    codes = res.scalars().all()
    max_num = 0
    for c in codes:
        if c.isdigit():
            max_num = max(max_num, int(c))
    return str(max_num + 1)


async def _get_inbound_store(db: AsyncSession, actor: User, store_id: uuid.UUID) -> Store:
    """Проверяет право can_inbound, существование склада и доступ к нему."""
    if not actor.has_permission("can_inbound"):
        raise PermissionDeniedError("Нет прав на выполнение приемки (can_inbound)")

    store_res = await db.execute(select(Store).where(Store.id == store_id))
    store = store_res.scalar_one_or_none()
    if not store:
        raise NotFoundError("Склад не найден")

    if not actor.has_store_access(store_id):
        raise PermissionDeniedError("Нет доступа к указанному складу")
    return store


async def _create_initial_receipt_record(
    db: AsyncSession,
    *,
    actor: User,
    store: Store,
    product: Product,
    code: str,
    qty: Decimal,
    state: str,
    product_type: str,
    batch_number: str,
    production_date: date,
    storage_responsible: str,
    from_location_name: str,
    custom_attributes: dict[str, object],
    notes: str | None,
    balance_before: Decimal,
    now_utc: datetime,
) -> tuple[uuid.UUID, Decimal]:
    """Валидирует и создает одну партию + событие первичной приемки без commit."""
    if product.base_unit and product.base_unit.code == "pcs":
        if qty % 1 != 0 or qty <= 0:
            raise DomainValidationError(
                f"Для штучного товара «{product.name}» количество должно быть строго положительным целым числом."
            )
    elif qty <= Decimal("0.000"):
        raise DomainValidationError("Количество принимаемой продукции должно быть больше нуля.")

    normalized_attrs = validate_product_configured_attributes(
        product, "INBOUND", custom_attributes
    )
    qr_payload = f"PKZ:{code}"
    balance_after = balance_before + qty

    initial_status = (
        PassportStatus.IN_PRODUCTION.value
        if store.store_type == StoreType.PRODUCTION.value
        else PassportStatus.IN_STOCK.value
    )

    passport_id = uuid.uuid4()
    passport = Passport(
        id=passport_id,
        passport_code=code,
        lineage_path=code,
        qr_payload=qr_payload,
        root_passport_id=passport_id,
        parent_passport_id=None,
        processing_act_id=None,
        child_seq=0,
        product_id=product.id,
        batch_number=batch_number.strip(),
        production_date=production_date,
        current_state=state.strip(),
        current_product_type=product_type.strip(),
        initial_qty=qty,
        current_qty=qty,
        current_store_id=store.id,
        pending_target_store_id=None,
        current_storage_responsible=storage_responsible.strip(),
        status=initial_status,
        custom_attributes=normalized_attrs,
        created_by_operator_id=actor.id,
        arrived_at_store_at=now_utc,
        created_at=now_utc,
        updated_at=now_utc,
    )
    db.add(passport)
    await db.flush()

    event = PassportEvent(
        passport_id=passport.id,
        event_type=PassportEventType.INITIAL_RECEIPT.value,
        state_snapshot=state.strip(),
        product_type_snapshot=product_type.strip(),
        product_name_snapshot=product.name,
        barcode_qr_snapshot=f"{product.barcode} / {qr_payload}",
        qty_snapshot=qty,
        qty_delta=Decimal("0.000"),
        batch_number_snapshot=batch_number.strip(),
        production_date_snapshot=production_date,
        storage_responsible_snapshot=storage_responsible.strip(),
        registered_at=now_utc,
        operator_id=actor.id,
        operator_name_snapshot=actor.full_name,
        to_location_name=store.name,
        to_store_id=store.id,
        from_location_name=from_location_name.strip() if from_location_name else "Поставщик сырья",
        from_store_id=None,
        balance_before_store=balance_before,
        balance_after_store=balance_after,
        state_changed_from=None,
        notes=notes,
        custom_attributes=normalized_attrs,
    )
    db.add(event)
    return passport.id, balance_after


async def create_initial_receipt(
    db: AsyncSession, actor: User, data: InitialReceiptCreate
) -> PassportRead:
    """
    Прямая приемка новой партии товара на любой доступный сотруднику склад (ССП, Склад сырья, Обвалка, СГП).
    Строго проверяет:
    - Право can_inbound (403)
    - Доступ к целевому складу (403)
    - Валидацию целого числа для штучных товаров (pcs)
    - Сохранение всех 10 полей в снимке событий
    """
    store = await _get_inbound_store(db, actor, data.store_id)

    prod_res = await db.execute(
        select(Product).where(Product.id == data.product_id).options(selectinload(Product.base_unit))
    )
    product = prod_res.scalar_one_or_none()
    if not product:
        raise NotFoundError("Товар не найден")

    code = await generate_next_root_code(db)
    balance_before = await calc_store_product_balance(db, store.id, product.id)
    passport_id, _ = await _create_initial_receipt_record(
        db,
        actor=actor,
        store=store,
        product=product,
        code=code,
        qty=data.qty,
        state=data.state,
        product_type=data.product_type,
        batch_number=data.batch_number,
        production_date=data.production_date,
        storage_responsible=data.storage_responsible,
        from_location_name=data.from_location_name,
        custom_attributes=data.custom_attributes,
        notes=data.notes,
        balance_before=balance_before,
        now_utc=datetime.now(timezone.utc),
    )
    await db.commit()

    return serialize_passport(await get_passport_by_id(db, passport_id))


async def create_initial_receipt_batch(
    db: AsyncSession, actor: User, data: InitialReceiptBatchCreate
) -> InitialReceiptBatchResult:
    """Атомарная многопозиционная первичная приемка нескольких товаров от поставщика."""
    store = await _get_inbound_store(db, actor, data.store_id)

    unique_pids = list({item.product_id for item in data.items})
    prod_res = await db.execute(
        select(Product)
        .where(Product.id.in_(unique_pids))
        .options(selectinload(Product.base_unit))
    )
    products_by_id = {p.id: p for p in prod_res.scalars().all()}

    for item in data.items:
        if item.product_id not in products_by_id:
            raise NotFoundError("Один из выбранных товаров не найден")

    next_code_num = int(await generate_next_root_code(db))
    default_type = "Г.П." if store.store_type == StoreType.FGS_WAREHOUSE.value else "Сырье пром."
    now_utc = datetime.now(timezone.utc)
    running_balances: dict[uuid.UUID, Decimal] = {}
    created_ids: list[uuid.UUID] = []

    for item in data.items:
        product = products_by_id[item.product_id]
        if product.id not in running_balances:
            running_balances[product.id] = await calc_store_product_balance(
                db, store.id, product.id
            )
        bal_before = running_balances[product.id]

        pid, bal_after = await _create_initial_receipt_record(
            db,
            actor=actor,
            store=store,
            product=product,
            code=str(next_code_num),
            qty=item.qty,
            state=item.state,
            product_type=(item.product_type or "").strip() or default_type,
            batch_number=(item.batch_number or "").strip() or data.batch_number,
            production_date=item.production_date or data.production_date,
            storage_responsible=data.storage_responsible,
            from_location_name=data.from_location_name,
            custom_attributes=item.custom_attributes,
            notes=data.notes,
            balance_before=bal_before,
            now_utc=now_utc,
        )
        running_balances[product.id] = bal_after
        next_code_num += 1
        created_ids.append(pid)

    await db.commit()
    received_passports = [
        serialize_passport(await get_passport_by_id(db, pid)) for pid in created_ids
    ]
    return InitialReceiptBatchResult(
        received_passports=received_passports,
        total_items=len(received_passports),
    )


async def check_batch_number_exists(
    db: AsyncSession, *, actor: User, batch_number: str
) -> BatchNumberCheckResult:
    """Проверяет, зарегистрирован ли уже указанный номер накладной/партии в БД."""
    clean = batch_number.strip()
    if not clean:
        return BatchNumberCheckResult(
            exists=False, batch_number="", exact_matches_count=0
        )

    variants = list({clean, clean.lower(), clean.upper(), clean.capitalize()})
    stmt = (
        select(Passport)
        .where(
            or_(
                func.lower(func.trim(Passport.batch_number)) == clean.lower(),
                func.trim(Passport.batch_number).in_(variants),
            )
        )
        .options(
            selectinload(Passport.current_store),
            selectinload(Passport.product),
        )
        .order_by(Passport.created_at.desc())
    )
    matches = list((await db.execute(stmt)).scalars().all())
    if not matches:
        return BatchNumberCheckResult(
            exists=False, batch_number=clean, exact_matches_count=0
        )

    active_matches = [
        p
        for p in matches
        if p.status in (PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value)
        and p.current_qty > Decimal("0.000")
    ]
    accessible_stores: list[str] = []
    accessible_products: list[str] = []
    seen_stores: set[str] = set()
    seen_products: set[str] = set()
    latest_date: date | None = None

    for p in matches:
        if actor.has_store_access(p.current_store_id):
            if p.current_store and p.current_store.name not in seen_stores:
                seen_stores.add(p.current_store.name)
                accessible_stores.append(p.current_store.name)
            if p.product and p.product.name not in seen_products:
                seen_products.add(p.product.name)
                accessible_products.append(p.product.name)
            if p.production_date and (latest_date is None or p.production_date > latest_date):
                latest_date = p.production_date

    return BatchNumberCheckResult(
        exists=True,
        batch_number=clean,
        exact_matches_count=len(matches),
        active_matches_count=len(active_matches),
        stores=accessible_stores,
        products=accessible_products[:5],
        latest_production_date=latest_date,
    )
