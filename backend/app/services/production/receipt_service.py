from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import select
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
from app.schemas.passport import InitialReceiptCreate, PassportRead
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
    if not actor.has_permission("can_inbound"):
        raise PermissionDeniedError("Нет прав на выполнение приемки (can_inbound)")

    store_res = await db.execute(select(Store).where(Store.id == data.store_id))
    store = store_res.scalar_one_or_none()
    if not store:
        raise NotFoundError("Склад не найден")

    # Проверка доступа к складу
    if not actor.has_store_access(data.store_id):
        raise PermissionDeniedError("Нет доступа к указанному складу")

    prod_res = await db.execute(
        select(Product).where(Product.id == data.product_id).options(selectinload(Product.base_unit))
    )
    product = prod_res.scalar_one_or_none()
    if not product:
        raise NotFoundError("Товар не найден")

    # Валидация штучного товара: строго целое число
    if product.base_unit and product.base_unit.code == "pcs":
        if data.qty % 1 != 0 or data.qty <= 0:
            raise DomainValidationError(
                f"Для штучного товара «{product.name}» количество должно быть строго положительным целым числом."
            )
    elif data.qty <= Decimal("0.000"):
        raise DomainValidationError("Количество принимаемой продукции должно быть больше нуля.")

    code = await generate_next_root_code(db)
    normalized_attrs = validate_product_configured_attributes(
        product, "INBOUND", data.custom_attributes
    )
    qr_payload = f"PKZ:{code}"
    now_utc = datetime.now(timezone.utc)

    balance_before = await calc_store_product_balance(db, store.id, product.id)
    balance_after = balance_before + data.qty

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
        batch_number=data.batch_number.strip(),
        production_date=data.production_date,
        current_state=data.state.strip(),
        current_product_type=data.product_type.strip(),
        initial_qty=data.qty,
        current_qty=data.qty,
        current_store_id=store.id,
        pending_target_store_id=None,
        current_storage_responsible=data.storage_responsible.strip(),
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
        state_snapshot=data.state.strip(),
        product_type_snapshot=data.product_type.strip(),
        product_name_snapshot=product.name,
        barcode_qr_snapshot=f"{product.barcode} / {qr_payload}",
        qty_snapshot=data.qty,
        qty_delta=Decimal("0.000"),
        batch_number_snapshot=data.batch_number.strip(),
        production_date_snapshot=data.production_date,
        storage_responsible_snapshot=data.storage_responsible.strip(),
        registered_at=now_utc,
        operator_id=actor.id,
        operator_name_snapshot=actor.full_name,
        to_location_name=store.name,
        to_store_id=store.id,
        from_location_name=data.from_location_name.strip() if data.from_location_name else "Поставщик сырья",
        from_store_id=None,
        balance_before_store=balance_before,
        balance_after_store=balance_after,
        state_changed_from=None,
        notes=data.notes,
        custom_attributes=normalized_attrs,
    )
    db.add(event)
    await db.commit()

    return serialize_passport(await get_passport_by_id(db, passport.id))
