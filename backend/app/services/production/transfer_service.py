from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import (
    BadRequestError,
    DomainValidationError,
    InsufficientStockError,
    NotFoundError,
    PermissionDeniedError,
)
from app.domain.enums import PassportEventType, PassportStatus, StoreType, UserRole
from app.models.passport import DispatchGroup, Passport, PassportEvent
from app.models.product import Product
from app.models.store import Store
from app.models.user import User
from app.schemas.passport import (
    AcceptReceiptBatchCreate,
    AcceptReceiptBatchResult,
    ConsumedBatchBrief,
    DispatchByProductCreate,
    DispatchByProductResult,
    DispatchGroupAcceptCreate,
    DispatchGroupAcceptResult,
    DispatchGroupBrief,
    DispatchGroupCreate,
    DispatchGroupResult,
    PassportAcceptReceiptCreate,
    PassportDispatchCreate,
    PassportDispatchResult,
    PassportRead,
)
from app.services.production.common import (
    allocate_dispatch_group_code,
    calc_store_product_balance,
    compute_priority_hint,
    fmt_qty,
    get_passport_by_id,
    serialize_dispatch_group,
    serialize_passport,
    validate_product_configured_attributes,
)


async def _sync_dispatch_group_status(db: AsyncSession, group_id: uuid.UUID | None) -> DispatchGroup | None:
    if not group_id:
        return None
    dg = (
        await db.execute(
            select(DispatchGroup)
            .where(DispatchGroup.id == group_id)
            .options(
                selectinload(DispatchGroup.from_store),
                selectinload(DispatchGroup.to_store),
                selectinload(DispatchGroup.created_by),
                selectinload(DispatchGroup.passports),
            )
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if not dg:
        return None
    statuses = [p.status for p in (dg.passports or [])]
    if not statuses or all(st != PassportStatus.IN_TRANSIT.value for st in statuses):
        dg.status = "ACCEPTED"
    elif any(st != PassportStatus.IN_TRANSIT.value for st in statuses):
        dg.status = "PARTIALLY_ACCEPTED"
    else:
        dg.status = "IN_TRANSIT"
    return dg


async def dispatch_passport(
    db: AsyncSession, actor: User, passport_id: uuid.UUID, data: PassportDispatchCreate
) -> PassportDispatchResult:
    """
    Отправка / Частичное дробление партии (Lot Splitting).
    - Если send_qty < current_qty:
      Родитель P уменьшает остаток (P.current_qty -= send_qty), счетчик P.child_seq += 1,
      создается дочерний паспорт ${P.passport_code}.${P.child_seq} (IN_TRANSIT).
      Для родителя сохраняется событие SPLIT_OUT, для дочернего — DISPATCH.
    - Если send_qty == current_qty:
      Отправляется весь паспорт целиком (status = IN_TRANSIT, pending_target_store = target).
    """
    if not actor.has_permission("can_outbound"):
        raise PermissionDeniedError("Нет прав на выполнение отправки (can_outbound)")

    send_qty = data.send_qty or data.actual_qty_at_dispatch or Decimal("0.000")
    if send_qty <= Decimal("0.000"):
        raise DomainValidationError("Количество для отправки должно быть больше нуля.")

    # Row-Level Locking SELECT ... FOR UPDATE на родительском паспорте
    stmt = (
        select(Passport)
        .where(Passport.id == passport_id)
        .options(
            selectinload(Passport.parent_passport),
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
        )
        .with_for_update()
    )
    res = await db.execute(stmt)
    parent = res.scalar_one_or_none()
    if not parent:
        raise NotFoundError("Паспорт ячейки не найден")

    if not actor.has_store_access(parent.current_store_id):
        raise PermissionDeniedError("Нет доступа к складу отправления")

    if parent.status not in (PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value):
        raise DomainValidationError(
            f"Невозможно отправить паспорт в статусе {parent.status}. Требуется IN_STOCK или IN_PRODUCTION."
        )

    product = parent.product
    if product and product.base_unit and product.base_unit.code == "pcs":
        if send_qty % 1 != 0:
            raise DomainValidationError(
                f"Для штучного товара «{product.name}» количество должно быть строго целым числом."
            )

    if send_qty > parent.current_qty:
        unit_lbl = product.base_unit.name if (product and product.base_unit) else "ед."
        raise DomainValidationError(
            f"Запрошенное количество ({send_qty} {unit_lbl}) превышает доступный остаток в ячейке ({parent.current_qty} {unit_lbl})!"
        )

    normalized_attrs = validate_product_configured_attributes(
        product, "OUTBOUND", data.custom_attributes
    )

    target_res = await db.execute(select(Store).where(Store.id == data.target_store_id))
    target_store = target_res.scalar_one_or_none()
    if not target_store:
        raise NotFoundError("Целевой склад не найден")

    current_store = parent.current_store
    now_utc = datetime.now(timezone.utc)
    unit_name = product.base_unit.name if (product and product.base_unit) else "кг"

    # Проверка очередности партий (FIFO/FEFO): фиксируем факт обхода без блокировки
    priority_hint = await compute_priority_hint(db, parent)
    fifo_bypassed = False
    recommended_code = None
    if not priority_hint.is_recommended_first and priority_hint.earlier_passport:
        fifo_bypassed = True
        recommended_code = priority_hint.earlier_passport.passport_code

    # CASE A: Частичное дробление партии (Lot Splitting: send_qty < current_qty или родитель уже дробился)
    if send_qty < parent.current_qty or (parent.child_seq and parent.child_seq > 0):
        parent.child_seq = (parent.child_seq or 0) + 1
        child_code = f"{parent.passport_code}.{parent.child_seq}"
        child_qr = f"PKZ:{child_code}"
        child_lineage = f"{parent.lineage_path or parent.passport_code}.{parent.child_seq}"
        root_id = parent.root_passport_id or parent.id

        # Update parent stock
        old_parent_qty = parent.current_qty
        parent.current_qty = old_parent_qty - send_qty
        if parent.current_qty == Decimal("0.000"):
            parent.status = PassportStatus.DEPLETED.value
        parent.updated_at = now_utc

        # Store balance calculation
        bal_curr_before = await calc_store_product_balance(db, current_store.id, product.id)
        bal_curr_after = max(Decimal("0.000"), bal_curr_before - send_qty)

        # 1. Event SPLIT_OUT on parent
        split_event = PassportEvent(
            passport_id=parent.id,
            event_type=PassportEventType.SPLIT_OUT.value,
            state_snapshot=parent.current_state,
            product_type_snapshot=parent.current_product_type,
            product_name_snapshot=product.name,
            barcode_qr_snapshot=f"{product.barcode} / {parent.qr_payload}",
            qty_snapshot=parent.current_qty,
            qty_delta=-send_qty,
            batch_number_snapshot=parent.batch_number,
            production_date_snapshot=parent.production_date,
            storage_responsible_snapshot=data.storage_responsible.strip(),
            registered_at=now_utc,
            operator_id=actor.id,
            operator_name_snapshot=actor.full_name,
            to_location_name=f"{target_store.name} (выделен № {child_code})",
            to_store_id=target_store.id,
            from_location_name=current_store.name,
            from_store_id=current_store.id,
            balance_before_store=bal_curr_before,
            balance_after_store=bal_curr_after,
            fifo_bypassed=fifo_bypassed,
            recommended_passport_code=recommended_code,
            state_changed_from=None,
            notes=f"Отделена дочерняя партия № {child_code} ({fmt_qty(send_qty)} {unit_name}) для отправки в {target_store.name}. Остаток родителя: {fmt_qty(parent.current_qty)} {unit_name}",
            custom_attributes=normalized_attrs,
        )
        db.add(split_event)

        # 2. Create child passport
        child_passport = Passport(
            passport_code=child_code,
            lineage_path=child_lineage,
            qr_payload=child_qr,
            root_passport_id=root_id,
            parent_passport_id=parent.id,
            processing_act_id=None,
            child_seq=0,
            product_id=product.id,
            batch_number=parent.batch_number,
            production_date=parent.production_date,
            current_state=data.state_at_dispatch.strip(),
            current_product_type=parent.current_product_type,
            initial_qty=send_qty,
            current_qty=send_qty,
            current_store_id=current_store.id,
            pending_target_store_id=target_store.id,
            current_storage_responsible=data.storage_responsible.strip(),
            status=PassportStatus.IN_TRANSIT.value,
            custom_attributes={**(parent.custom_attributes or {}), **normalized_attrs},
            created_by_operator_id=actor.id,
            arrived_at_store_at=now_utc,
            created_at=now_utc,
            updated_at=now_utc,
        )
        db.add(child_passport)
        await db.flush()

        # 3. Event DISPATCH on child
        state_changed = (
            parent.current_state != data.state_at_dispatch.strip()
            if parent.current_state
            else False
        )
        child_dispatch_event = PassportEvent(
            passport_id=child_passport.id,
            event_type=PassportEventType.DISPATCH.value,
            state_snapshot=data.state_at_dispatch.strip(),
            product_type_snapshot=parent.current_product_type,
            product_name_snapshot=product.name,
            barcode_qr_snapshot=f"{product.barcode} / {child_qr}",
            qty_snapshot=send_qty,
            qty_delta=Decimal("0.000"),
            batch_number_snapshot=parent.batch_number,
            production_date_snapshot=parent.production_date,
            storage_responsible_snapshot=data.storage_responsible.strip(),
            registered_at=now_utc,
            operator_id=actor.id,
            operator_name_snapshot=actor.full_name,
            to_location_name=target_store.name,
            to_store_id=target_store.id,
            from_location_name=current_store.name,
            from_store_id=current_store.id,
            balance_before_store=bal_curr_before,
            balance_after_store=bal_curr_after,
            fifo_bypassed=fifo_bypassed,
            recommended_passport_code=recommended_code,
            state_changed_from=parent.current_state if state_changed else None,
            notes=data.notes or f"Отправка дочерней партии № {child_code} (родитель № {parent.passport_code})",
            custom_attributes=normalized_attrs,
        )
        db.add(child_dispatch_event)
        await db.commit()

        p_fresh = await get_passport_by_id(db, parent.id)
        c_fresh = await get_passport_by_id(db, child_passport.id)
        return PassportDispatchResult(
            parent_passport=serialize_passport(p_fresh),
            dispatched_passport=serialize_passport(c_fresh),
            split_occurred=True,
            remaining_qty_in_parent=p_fresh.current_qty,
        )

    # CASE B: Отправка всего паспорта целиком (send_qty == parent.current_qty)
    old_state = parent.current_state
    new_state = data.state_at_dispatch.strip()
    state_changed_from = old_state if old_state != new_state else None

    bal_curr_before = await calc_store_product_balance(db, current_store.id, product.id)
    bal_curr_after = max(Decimal("0.000"), bal_curr_before - parent.current_qty)

    parent.status = PassportStatus.IN_TRANSIT.value
    parent.pending_target_store_id = target_store.id
    parent.pending_target_store = target_store
    parent.current_state = new_state
    parent.current_storage_responsible = data.storage_responsible.strip()
    if normalized_attrs:
        parent.custom_attributes = {**(parent.custom_attributes or {}), **normalized_attrs}
    parent.updated_at = now_utc

    event = PassportEvent(
        passport_id=parent.id,
        event_type=PassportEventType.DISPATCH.value,
        state_snapshot=new_state,
        product_type_snapshot=parent.current_product_type,
        product_name_snapshot=product.name,
        barcode_qr_snapshot=f"{product.barcode} / {parent.qr_payload}",
        qty_snapshot=parent.current_qty,
        qty_delta=Decimal("0.000"),
        batch_number_snapshot=parent.batch_number,
        production_date_snapshot=parent.production_date,
        storage_responsible_snapshot=data.storage_responsible.strip(),
        registered_at=now_utc,
        operator_id=actor.id,
        operator_name_snapshot=actor.full_name,
        to_location_name=target_store.name,
        to_store_id=target_store.id,
        from_location_name=current_store.name,
        from_store_id=current_store.id,
        balance_before_store=bal_curr_before,
        balance_after_store=bal_curr_after,
        fifo_bypassed=fifo_bypassed,
        recommended_passport_code=recommended_code,
        state_changed_from=state_changed_from,
        notes=data.notes or f"Отправка партии № {parent.passport_code} целиком ({fmt_qty(parent.current_qty)} {unit_name})",
        custom_attributes=normalized_attrs,
    )
    db.add(event)
    await db.commit()

    p_fresh = await get_passport_by_id(db, parent.id)
    return PassportDispatchResult(
        parent_passport=None,
        dispatched_passport=serialize_passport(p_fresh),
        split_occurred=False,
        remaining_qty_in_parent=Decimal("0.000"),
    )


async def list_in_transit_passports(
    db: AsyncSession,
    store_id: uuid.UUID | None = None,
    actor: User | None = None,
) -> list[PassportRead]:
    """Список ячеек, находящихся в пути (IN_TRANSIT) с жесткой адресностью по складам приемки."""
    stmt = (
        select(Passport)
        .where(Passport.status == PassportStatus.IN_TRANSIT.value)
        .options(
            selectinload(Passport.parent_passport),
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
            selectinload(Passport.pending_target_store),
            selectinload(Passport.created_by),
            selectinload(Passport.events),
            selectinload(Passport.processing_act),
            selectinload(Passport.dispatch_group).selectinload(DispatchGroup.from_store),
            selectinload(Passport.dispatch_group).selectinload(DispatchGroup.to_store),
            selectinload(Passport.dispatch_group).selectinload(DispatchGroup.created_by),
            selectinload(Passport.dispatch_group).selectinload(DispatchGroup.passports),
        )
    )
    if store_id:
        stmt = stmt.where(Passport.pending_target_store_id == store_id)
    elif actor and actor.role not in (UserRole.SUPER_ADMIN.value, UserRole.DIRECTOR.value):
        # Жесткая адресность: рабочий видит входящие отправки ТОЛЬКО для своих целевых складов
        user_stores = list(getattr(actor, "stores", []) or [])
        accessible_ids = [s.id for s in user_stores]
        if actor.store_id and actor.store_id not in accessible_ids:
            accessible_ids.append(actor.store_id)
        if not accessible_ids:
            return []
        stmt = stmt.where(Passport.pending_target_store_id.in_(accessible_ids))

    stmt = stmt.order_by(Passport.updated_at.desc()).execution_options(populate_existing=True)
    res = await db.execute(stmt)
    return [serialize_passport(p) for p in res.scalars().all()]


async def _apply_accept_passport_record(
    db: AsyncSession,
    *,
    actor: User,
    passport: Passport,
    target_store: Store,
    orig_store: Store,
    actual_qty_at_receipt: Decimal,
    state_at_receipt: str,
    storage_responsible: str,
    notes: str | None,
    custom_attributes: dict[str, object],
    balance_before: Decimal,
    now_utc: datetime,
) -> tuple[uuid.UUID, Decimal, uuid.UUID | None]:
    """Применяет приемку (IN_TRANSIT -> IN_STOCK/IN_PRODUCTION) к одной ячейке без commit."""
    if passport.status != PassportStatus.IN_TRANSIT.value:
        raise DomainValidationError(
            f"Невозможно принять ячейку № {passport.passport_code} в статусе {passport.status}. Ячейка должна быть IN_TRANSIT."
        )

    if not passport.pending_target_store_id:
        raise DomainValidationError("У перемещаемой ячейки не указан целевой склад.")

    if not actor.has_store_access(passport.pending_target_store_id):
        raise PermissionDeniedError("Нет доступа к целевому складу для завершения приемки.")

    product = passport.product
    if product and product.base_unit and product.base_unit.code == "pcs":
        if actual_qty_at_receipt % 1 != 0 or actual_qty_at_receipt <= 0:
            raise DomainValidationError(
                f"Для штучного товара «{product.name}» количество должно быть строго целым числом."
            )

    normalized_attrs = validate_product_configured_attributes(
        product, "INBOUND", custom_attributes
    )

    old_state = passport.current_state
    new_state = state_at_receipt.strip()
    state_changed_from = old_state if old_state != new_state else None

    old_qty = passport.current_qty
    new_qty = actual_qty_at_receipt
    qty_delta = new_qty - old_qty

    new_status = (
        PassportStatus.IN_PRODUCTION.value
        if target_store.store_type == StoreType.PRODUCTION.value
        else PassportStatus.IN_STOCK.value
    )
    balance_after = balance_before + new_qty

    passport.current_store_id = target_store.id
    passport.current_store = target_store
    passport.pending_target_store_id = None
    passport.pending_target_store = None
    passport.arrived_at_store_at = now_utc
    passport.status = new_status
    passport.current_state = new_state
    passport.current_qty = new_qty
    passport.current_storage_responsible = storage_responsible.strip()
    if normalized_attrs:
        passport.custom_attributes = {**(passport.custom_attributes or {}), **normalized_attrs}
    passport.updated_at = now_utc

    event = PassportEvent(
        passport_id=passport.id,
        dispatch_group_id=passport.dispatch_group_id,
        event_type=PassportEventType.ACCEPT_RECEIPT.value,
        state_snapshot=new_state,
        product_type_snapshot=passport.current_product_type,
        product_name_snapshot=product.name,
        barcode_qr_snapshot=f"{product.barcode} / {passport.qr_payload}",
        qty_snapshot=new_qty,
        qty_delta=qty_delta,
        batch_number_snapshot=passport.batch_number,
        production_date_snapshot=passport.production_date,
        storage_responsible_snapshot=storage_responsible.strip(),
        registered_at=now_utc,
        operator_id=actor.id,
        operator_name_snapshot=actor.full_name,
        to_location_name=target_store.name,
        to_store_id=target_store.id,
        from_location_name=orig_store.name,
        from_store_id=orig_store.id,
        balance_before_store=balance_before,
        balance_after_store=balance_after,
        state_changed_from=state_changed_from,
        notes=notes,
        custom_attributes=normalized_attrs,
    )
    db.add(event)
    return passport.id, balance_after, passport.dispatch_group_id


async def accept_passport_receipt(
    db: AsyncSession, actor: User, passport_id: uuid.UUID, data: PassportAcceptReceiptCreate
) -> PassportRead:
    """Приемка ячейки на целевом складе / цехе (Handshake confirmation)."""
    if not actor.has_permission("can_inbound"):
        raise PermissionDeniedError("Нет прав на выполнение приемки (can_inbound)")

    stmt = (
        select(Passport)
        .where(Passport.id == passport_id)
        .options(
            selectinload(Passport.parent_passport),
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
            selectinload(Passport.pending_target_store),
        )
        .with_for_update()
    )
    res = await db.execute(stmt)
    passport = res.scalar_one_or_none()
    if not passport:
        raise NotFoundError("Паспорт ячейки не найден")

    if passport.status != PassportStatus.IN_TRANSIT.value:
        raise DomainValidationError(
            f"Невозможно принять ячейку в статусе {passport.status}. Ячейка должна быть IN_TRANSIT."
        )

    if not passport.pending_target_store_id:
        raise DomainValidationError("У перемещаемой ячейки не указан целевой склад.")

    if not actor.has_store_access(passport.pending_target_store_id):
        raise PermissionDeniedError("Нет доступа к целевому складу для завершения приемки.")

    target_res = await db.execute(select(Store).where(Store.id == passport.pending_target_store_id))
    target_store = target_res.scalar_one()

    orig_store_res = await db.execute(select(Store).where(Store.id == passport.current_store_id))
    orig_store = orig_store_res.scalar_one()

    balance_before = await calc_store_product_balance(db, target_store.id, passport.product.id)
    _, _, dispatch_group_id = await _apply_accept_passport_record(
        db,
        actor=actor,
        passport=passport,
        target_store=target_store,
        orig_store=orig_store,
        actual_qty_at_receipt=data.actual_qty_at_receipt,
        state_at_receipt=data.state_at_receipt,
        storage_responsible=data.storage_responsible,
        notes=data.notes,
        custom_attributes=data.custom_attributes,
        balance_before=balance_before,
        now_utc=datetime.now(timezone.utc),
    )

    await db.flush()
    if dispatch_group_id:
        await _sync_dispatch_group_status(db, dispatch_group_id)
    await db.commit()

    return serialize_passport(await get_passport_by_id(db, passport.id))


async def accept_passport_receipt_batch(
    db: AsyncSession, actor: User, data: AcceptReceiptBatchCreate
) -> AcceptReceiptBatchResult:
    """Атомарная многопозиционная приемка выбранных входящих партий одним запросом."""
    if not actor.has_permission("can_inbound"):
        raise PermissionDeniedError("Нет прав на выполнение приемки (can_inbound)")

    seen_ids: set[uuid.UUID] = set()
    requested_ids: list[uuid.UUID] = []
    for item in data.items:
        if item.passport_id in seen_ids:
            raise BadRequestError("Дублирующаяся партия в списке приемки.")
        seen_ids.add(item.passport_id)
        requested_ids.append(item.passport_id)

    stmt = (
        select(Passport)
        .where(Passport.id.in_(requested_ids))
        .options(
            selectinload(Passport.parent_passport),
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
            selectinload(Passport.pending_target_store),
        )
        .with_for_update()
    )
    passports = list((await db.execute(stmt)).scalars().all())
    by_id = {p.id: p for p in passports}

    store_ids: set[uuid.UUID] = set()
    for pid in requested_ids:
        p = by_id.get(pid)
        if not p:
            raise NotFoundError("Одна из выбранных партий не найдена")
        if p.status != PassportStatus.IN_TRANSIT.value:
            raise DomainValidationError(
                f"Партия № {p.passport_code} уже не находится в пути (статус: {p.status})."
            )
        if not p.pending_target_store_id:
            raise DomainValidationError(
                f"У партии № {p.passport_code} не указан целевой склад."
            )
        if not actor.has_store_access(p.pending_target_store_id):
            raise PermissionDeniedError(
                f"Нет доступа к целевому складу для приемки партии № {p.passport_code}."
            )
        store_ids.add(p.pending_target_store_id)
        store_ids.add(p.current_store_id)

    stores_res = await db.execute(select(Store).where(Store.id.in_(list(store_ids))))
    stores_by_id = {s.id: s for s in stores_res.scalars().all()}

    now_utc = datetime.now(timezone.utc)
    running_balances: dict[tuple[uuid.UUID, uuid.UUID], Decimal] = {}
    affected_group_ids: set[uuid.UUID] = set()
    accepted_ids: list[uuid.UUID] = []

    for item in data.items:
        p = by_id[item.passport_id]
        target_store = stores_by_id[p.pending_target_store_id]  # type: ignore[index]
        orig_store = stores_by_id[p.current_store_id]
        bal_key = (target_store.id, p.product_id)
        if bal_key not in running_balances:
            running_balances[bal_key] = await calc_store_product_balance(
                db, target_store.id, p.product_id
            )
        bal_before = running_balances[bal_key]

        pid_done, bal_after, group_id = await _apply_accept_passport_record(
            db,
            actor=actor,
            passport=p,
            target_store=target_store,
            orig_store=orig_store,
            actual_qty_at_receipt=item.actual_qty_at_receipt,
            state_at_receipt=item.state_at_receipt,
            storage_responsible=data.storage_responsible,
            notes=data.notes,
            custom_attributes=item.custom_attributes,
            balance_before=bal_before,
            now_utc=now_utc,
        )
        running_balances[bal_key] = bal_after
        accepted_ids.append(pid_done)
        if group_id:
            affected_group_ids.add(group_id)

    await db.flush()
    for gid in affected_group_ids:
        await _sync_dispatch_group_status(db, gid)
    await db.commit()

    accepted_reads = [
        serialize_passport(await get_passport_by_id(db, pid)) for pid in accepted_ids
    ]
    return AcceptReceiptBatchResult(
        accepted_passports=accepted_reads,
        accepted_count=len(accepted_reads),
    )


async def dispatch_by_product(
    db: AsyncSession, actor: User, data: DispatchByProductCreate
) -> DispatchByProductResult:
    """
    Отправка товара со склада по суммарному остатку за 1 атомарную SQL-транзакцию (SELECT ... FOR UPDATE):
    - Автоматически списывает активные партии на складе от самой ранней к самой новой
      (production_date ASC, arrived_at_store_at ASC, created_at ASC, passport_code ASC).
    - Доводит исчерпанные партии до status=DEPLETED (0), частичную последнюю уменьшает.
    - Создает ОДНУ исходящую партию/паспорт на полный запрошенный вес (IN_TRANSIT на склад или SHIPPED клиенту)
      с записью состава исходных партий и точными balance_before_store / balance_after_store.
    """
    if not actor.has_permission("can_outbound"):
        raise PermissionDeniedError("Нет прав на выполнение отправки (can_outbound)")

    if not actor.has_store_access(data.source_store_id):
        raise PermissionDeniedError("Нет доступа к складу отправления")

    send_qty = data.send_qty or data.actual_qty_at_dispatch or Decimal("0.000")
    if send_qty <= Decimal("0.000"):
        raise DomainValidationError("Количество для отправки должно быть больше нуля.")

    src_res = await db.execute(select(Store).where(Store.id == data.source_store_id))
    source_store = src_res.scalar_one_or_none()
    if not source_store:
        raise NotFoundError("Склад отправления не найден")

    prod_res = await db.execute(
        select(Product).where(Product.id == data.product_id).options(selectinload(Product.base_unit))
    )
    product = prod_res.scalar_one_or_none()
    if not product:
        raise NotFoundError("Товар не найден")

    if product.base_unit and product.base_unit.code == "pcs":
        if send_qty % 1 != 0:
            raise DomainValidationError(
                f"Для штучного товара «{product.name}» количество должно быть строго целым числом."
            )

    target_store: Store | None = None
    if data.target_store_id and not data.is_external_shipment:
        if data.target_store_id == source_store.id:
            raise DomainValidationError("Целевой склад должен отличаться от склада отправления.")
        t_res = await db.execute(select(Store).where(Store.id == data.target_store_id))
        target_store = t_res.scalar_one_or_none()
        if not target_store:
            raise NotFoundError("Целевой склад не найден")

    normalized_attrs = validate_product_configured_attributes(
        product, "OUTBOUND", data.custom_attributes
    )

    clean_source_state = data.source_state.strip() if data.source_state and data.source_state.strip() else None

    # Row-Level Locking SELECT ... FOR UPDATE на активных паспортах товара на складе
    stmt = (
        select(Passport)
        .where(
            Passport.current_store_id == source_store.id,
            Passport.product_id == product.id,
            Passport.status.in_([PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value]),
            Passport.current_qty > Decimal("0.000"),
        )
    )
    if clean_source_state:
        stmt = stmt.where(Passport.current_state == clean_source_state)

    stmt = (
        stmt.options(selectinload(Passport.product).selectinload(Product.base_unit))
        .order_by(
            Passport.production_date.asc(),
            Passport.arrived_at_store_at.asc(),
            Passport.created_at.asc(),
            Passport.passport_code.asc(),
        )
        .with_for_update()
    )
    batches = list((await db.execute(stmt)).scalars().all())
    available_qty = sum((b.current_qty for b in batches), Decimal("0.000"))

    unit_name = product.base_unit.name if (product and product.base_unit) else "кг"
    if clean_source_state:
        if send_qty > available_qty:
            raise InsufficientStockError(
                f"Недостаточно остатка «{product.name}» в состоянии «{clean_source_state}» на складе «{source_store.name}» (доступно {fmt_qty(available_qty)} {unit_name}, запрошено {fmt_qty(send_qty)} {unit_name})!"
            )
        balance_before = await calc_store_product_balance(db, source_store.id, product.id)
    else:
        balance_before = available_qty
        if send_qty > balance_before:
            raise InsufficientStockError(
                f"Запрошенное количество ({fmt_qty(send_qty)} {unit_name}) превышает общий остаток на складе ({fmt_qty(balance_before)} {unit_name})!"
            )
        target_state_clean = data.state_at_dispatch.strip()
        batches.sort(
            key=lambda b: 0 if (b.current_state or "").strip() == target_state_clean else 1
        )

    balance_after = max(Decimal("0.000"), balance_before - send_qty)
    now_utc = datetime.now(timezone.utc)

    # Полный перенос одной целой недробившейся партии сохраняет её оригинальный номер (№ X)
    if (
        len(batches) == 1
        and send_qty == batches[0].current_qty
        and (batches[0].child_seq or 0) == 0
    ):
        single = batches[0]
        old_state = single.current_state
        new_state = data.state_at_dispatch.strip()
        state_changed_from = old_state if old_state != new_state else None
        dest_name = (
            target_store.name
            if target_store
            else ((data.to_location_name or "").strip() or "Отгрузка клиенту")
        )
        outgoing_status = PassportStatus.IN_TRANSIT.value if target_store else PassportStatus.SHIPPED.value
        outgoing_event_type = (
            PassportEventType.DISPATCH.value if target_store else PassportEventType.SHIPMENT.value
        )

        single.status = outgoing_status
        single.pending_target_store_id = target_store.id if target_store else None
        single.current_state = new_state
        single.current_storage_responsible = data.storage_responsible.strip()
        if normalized_attrs:
            single.custom_attributes = {**(single.custom_attributes or {}), **normalized_attrs}
        single.updated_at = now_utc

        whole_event = PassportEvent(
            passport_id=single.id,
            event_type=outgoing_event_type,
            state_snapshot=new_state,
            product_type_snapshot=single.current_product_type,
            product_name_snapshot=product.name,
            barcode_qr_snapshot=f"{product.barcode} / {single.qr_payload}",
            qty_snapshot=send_qty,
            qty_delta=Decimal("0.000") if target_store else -send_qty,
            batch_number_snapshot=single.batch_number,
            production_date_snapshot=single.production_date,
            storage_responsible_snapshot=data.storage_responsible.strip(),
            registered_at=now_utc,
            operator_id=actor.id,
            operator_name_snapshot=actor.full_name,
            to_location_name=dest_name,
            to_store_id=target_store.id if target_store else None,
            from_location_name=source_store.name,
            from_store_id=source_store.id,
            balance_before_store=balance_before,
            balance_after_store=balance_after,
            fifo_bypassed=False,
            recommended_passport_code=None,
            state_changed_from=state_changed_from,
            notes=data.notes or f"Отправка партии № {single.passport_code} целиком ({fmt_qty(send_qty)} {unit_name})",
            custom_attributes=normalized_attrs,
        )
        db.add(whole_event)
        await db.commit()

        single_fresh = await get_passport_by_id(db, single.id)
        return DispatchByProductResult(
            dispatched_passport=serialize_passport(single_fresh),
            source_batches=[
                ConsumedBatchBrief(
                    passport_id=single.id,
                    passport_code=single.passport_code,
                    taken_qty=send_qty,
                    remaining_qty=Decimal("0.000") if not target_store else single.current_qty,
                    status=single_fresh.status,
                )
            ],
            balance_before_store=balance_before,
            balance_after_store=balance_after,
            split_occurred=False,
        )

    remaining_to_take = send_qty
    running_bal = balance_before
    consumed: list[dict[str, object]] = []

    for b in batches:
        if remaining_to_take <= Decimal("0.000"):
            break
        take = min(b.current_qty, remaining_to_take)
        bal_before_step = running_bal
        running_bal = max(Decimal("0.000"), running_bal - take)

        b.current_qty = max(Decimal("0.000"), b.current_qty - take)
        b.child_seq = (b.child_seq or 0) + 1
        if b.current_qty == Decimal("0.000"):
            b.status = PassportStatus.DEPLETED.value
        b.updated_at = now_utc

        consumed.append({
            "batch": b,
            "taken_qty": take,
            "remaining_qty": b.current_qty,
            "bal_before": bal_before_step,
            "bal_after": running_bal,
        })
        remaining_to_take -= take

    primary: Passport = consumed[0]["batch"]  # type: ignore[assignment]
    # Подбираем уникальный код дочерней исходящей партии
    seq_candidate = primary.child_seq
    while True:
        child_code = f"{primary.passport_code}.{seq_candidate}"
        exists = (await db.execute(select(Passport.id).where(Passport.passport_code == child_code))).scalar_one_or_none()
        if not exists:
            primary.child_seq = seq_candidate
            break
        seq_candidate += 1

    child_qr = f"PKZ:{child_code}"
    child_lineage = f"{primary.lineage_path or primary.passport_code}.{seq_candidate}"
    dest_name = target_store.name if target_store else ((data.to_location_name or "").strip() or "Отгрузка клиенту")

    # Записываем SPLIT_OUT для каждой списанной исходной партии
    for c in consumed:
        b: Passport = c["batch"]  # type: ignore[assignment]
        take: Decimal = c["taken_qty"]  # type: ignore[assignment]
        bal_b: Decimal = c["bal_before"]  # type: ignore[assignment]
        bal_a: Decimal = c["bal_after"]  # type: ignore[assignment]

        split_ev = PassportEvent(
            passport_id=b.id,
            event_type=PassportEventType.SPLIT_OUT.value,
            state_snapshot=b.current_state,
            product_type_snapshot=b.current_product_type,
            product_name_snapshot=product.name,
            barcode_qr_snapshot=f"{product.barcode} / {b.qr_payload}",
            qty_snapshot=b.current_qty,
            qty_delta=-take,
            batch_number_snapshot=b.batch_number,
            production_date_snapshot=b.production_date,
            storage_responsible_snapshot=data.storage_responsible.strip(),
            registered_at=now_utc,
            operator_id=actor.id,
            operator_name_snapshot=actor.full_name,
            to_location_name=f"{dest_name} (в партию № {child_code})",
            to_store_id=target_store.id if target_store else None,
            from_location_name=source_store.name,
            from_store_id=source_store.id,
            balance_before_store=bal_b,
            balance_after_store=bal_a,
            fifo_bypassed=False,
            recommended_passport_code=None,
            state_changed_from=None,
            notes=f"Списано {fmt_qty(take)} {unit_name} в исходящую партию № {child_code}. Остаток: {fmt_qty(b.current_qty)} {unit_name}",
            custom_attributes=normalized_attrs,
        )
        db.add(split_ev)

    # Создаем ОДНУ исходящую партию/паспорт на суммарный запрошенный вес
    outgoing_status = PassportStatus.IN_TRANSIT.value if target_store else PassportStatus.SHIPPED.value
    outgoing_event_type = PassportEventType.DISPATCH.value if target_store else PassportEventType.SHIPMENT.value
    origin_parts = [
        f"№ {c['batch'].passport_code} ({fmt_qty(c['taken_qty'])} {unit_name})"  # type: ignore[attr-defined, arg-type]
        for c in consumed
    ]
    origin_summary = f"Собрано из партий: {', '.join(origin_parts)}"
    full_note = f"{origin_summary} • {data.notes.strip()}" if (data.notes and data.notes.strip()) else origin_summary

    state_changed = (
        primary.current_state != data.state_at_dispatch.strip()
        if primary.current_state
        else False
    )

    outgoing = Passport(
        passport_code=child_code,
        lineage_path=child_lineage,
        qr_payload=child_qr,
        root_passport_id=primary.root_passport_id or primary.id,
        parent_passport_id=primary.id,
        processing_act_id=None,
        child_seq=0,
        product_id=product.id,
        batch_number=primary.batch_number,
        production_date=primary.production_date,
        current_state=data.state_at_dispatch.strip(),
        current_product_type=primary.current_product_type,
        initial_qty=send_qty,
        current_qty=send_qty,
        current_store_id=source_store.id,
        pending_target_store_id=target_store.id if target_store else None,
        current_storage_responsible=data.storage_responsible.strip(),
        status=outgoing_status,
        custom_attributes=normalized_attrs,
        created_by_operator_id=actor.id,
        arrived_at_store_at=now_utc,
        created_at=now_utc,
        updated_at=now_utc,
    )
    db.add(outgoing)
    await db.flush()

    outgoing_event = PassportEvent(
        passport_id=outgoing.id,
        event_type=outgoing_event_type,
        state_snapshot=data.state_at_dispatch.strip(),
        product_type_snapshot=primary.current_product_type,
        product_name_snapshot=product.name,
        barcode_qr_snapshot=f"{product.barcode} / {child_qr}",
        qty_snapshot=send_qty,
        qty_delta=Decimal("0.000") if target_store else -send_qty,
        batch_number_snapshot=primary.batch_number,
        production_date_snapshot=primary.production_date,
        storage_responsible_snapshot=data.storage_responsible.strip(),
        registered_at=now_utc,
        operator_id=actor.id,
        operator_name_snapshot=actor.full_name,
        to_location_name=dest_name,
        to_store_id=target_store.id if target_store else None,
        from_location_name=source_store.name,
        from_store_id=source_store.id,
        balance_before_store=balance_before,
        balance_after_store=balance_after,
        fifo_bypassed=False,
        recommended_passport_code=None,
        state_changed_from=primary.current_state if state_changed else None,
        notes=full_note,
        custom_attributes=normalized_attrs,
    )
    db.add(outgoing_event)
    await db.commit()

    outgoing_fresh = await get_passport_by_id(db, outgoing.id)
    source_briefs = [
        ConsumedBatchBrief(
            passport_id=c["batch"].id,  # type: ignore[attr-defined]
            passport_code=c["batch"].passport_code,  # type: ignore[attr-defined]
            taken_qty=c["taken_qty"],  # type: ignore[arg-type]
            remaining_qty=c["remaining_qty"],  # type: ignore[arg-type]
            status=c["batch"].status,  # type: ignore[attr-defined]
        )
        for c in consumed
    ]

    return DispatchByProductResult(
        dispatched_passport=serialize_passport(outgoing_fresh),
        source_batches=source_briefs,
        balance_before_store=balance_before,
        balance_after_store=balance_after,
        split_occurred=True,
    )


async def dispatch_group(
    db: AsyncSession, actor: User, data: DispatchGroupCreate
) -> DispatchGroupResult:
    """
    Многопозиционная отправка с выбранного склада на целевой склад в одной SQL-транзакции:
    - При len(items) >= 2 создает DispatchGroup (ОТП-XXX) и привязывает все отправляемые паспорта.
    - При len(items) == 1 отправляет как одиночный паспорт без лишней обертки группы.
    - При ошибке в любой позиции вся транзакция откатывается (400 Bad Request).
    """
    if not actor.has_permission("can_outbound"):
        raise PermissionDeniedError("Нет прав на выполнение отправки (can_outbound)")

    if not actor.has_store_access(data.from_store_id):
        raise PermissionDeniedError("Нет доступа к складу отправления")

    if data.from_store_id == data.to_store_id:
        raise BadRequestError("Целевой склад должен отличаться от склада отправления.")

    from_store = (
        await db.execute(select(Store).where(Store.id == data.from_store_id))
    ).scalar_one_or_none()
    if not from_store:
        raise NotFoundError("Склад отправления не найден")

    to_store = (
        await db.execute(select(Store).where(Store.id == data.to_store_id))
    ).scalar_one_or_none()
    if not to_store:
        raise NotFoundError("Целевой склад не найден")

    clean_responsible = data.storage_responsible.strip()
    seen_codes: set[str] = set()
    resolved_items: list[tuple[Passport, Decimal, str]] = []

    for item in data.items:
        raw_code = item.passport_code.strip()
        if raw_code.upper().startswith("PKZ:"):
            raw_code = raw_code[4:].strip()
        low_code = raw_code.lower()
        if not raw_code:
            raise BadRequestError("Укажите номер партии для каждой позиции отправки.")
        if low_code in seen_codes:
            raise BadRequestError(
                f"Партия № {raw_code} указана в отправке более одного раза."
            )
        seen_codes.add(low_code)

        # Загружаем с блокировкой SELECT ... FOR UPDATE
        stmt = (
            select(Passport)
            .where(Passport.passport_code.ilike(raw_code))
            .options(
                selectinload(Passport.product).selectinload(Product.base_unit),
                selectinload(Passport.current_store),
            )
            .with_for_update()
        )
        p = (await db.execute(stmt)).scalars().first()
        if not p:
            raise BadRequestError(f"Партия № {raw_code} не найдена.")

        if p.current_store_id != from_store.id:
            store_lbl = p.current_store.name if p.current_store else "другом складе"
            raise BadRequestError(
                f"Партия № {p.passport_code} находится на складе «{store_lbl}», а не на складе «{from_store.name}»."
            )

        if p.status not in (
            PassportStatus.IN_STOCK.value,
            PassportStatus.IN_PRODUCTION.value,
        ):
            raise BadRequestError(
                f"Партия № {p.passport_code} недоступна для отправки (статус: {p.status})."
            )

        product = p.product
        unit_name = (
            product.base_unit.name if (product and getattr(product, "base_unit", None)) else "кг"
        )
        unit_code = (
            product.base_unit.code if (product and getattr(product, "base_unit", None)) else "kg"
        )

        if unit_code == "pcs" and (item.qty % 1 != 0 or item.qty <= Decimal("0")):
            raise BadRequestError(
                f"Для штучного товара «{product.name}» (партия № {p.passport_code}) количество должно быть строго целым числом."
            )

        if item.qty <= Decimal("0") or item.qty > p.current_qty:
            raise BadRequestError(
                f"По партии № {p.passport_code} запрошено {fmt_qty(item.qty)} {unit_name}, "
                f"но доступный остаток составляет {fmt_qty(p.current_qty)} {unit_name}."
            )

        new_state = (item.state or "").strip() or p.current_state
        resolved_items.append((p, item.qty, new_state))

    now_utc = datetime.now(timezone.utc)
    group_obj: DispatchGroup | None = None
    if len(resolved_items) >= 2:
        dg_code = await allocate_dispatch_group_code(db)
        group_obj = DispatchGroup(
            group_code=dg_code,
            from_store_id=from_store.id,
            to_store_id=to_store.id,
            created_by_id=actor.id,
            status="IN_TRANSIT",
            comment=(data.comment or "").strip() or None,
            created_at=now_utc,
        )
        db.add(group_obj)
        await db.flush()

    running_balances: dict[uuid.UUID, Decimal] = {}
    dispatched_ids: list[uuid.UUID] = []
    total_qty = Decimal("0.000")

    for p, send_qty, new_state in resolved_items:
        product = p.product
        unit_name = (
            product.base_unit.name if (product and getattr(product, "base_unit", None)) else "кг"
        )
        if product.id not in running_balances:
            running_balances[product.id] = await calc_store_product_balance(
                db, from_store.id, product.id
            )
        bal_before = running_balances[product.id]
        bal_after = max(Decimal("0.000"), bal_before - send_qty)
        running_balances[product.id] = bal_after

        priority_hint = await compute_priority_hint(db, p)
        fifo_bypassed = False
        recommended_code = None
        if not priority_hint.is_recommended_first and priority_hint.earlier_passport:
            fifo_bypassed = True
            recommended_code = priority_hint.earlier_passport.passport_code

        total_qty += send_qty

        # Полная отправка целой недробившейся партии сохраняет номер
        if send_qty == p.current_qty and (p.child_seq or 0) == 0:
            old_state = p.current_state
            state_changed_from = old_state if old_state != new_state else None
            p.status = PassportStatus.IN_TRANSIT.value
            p.pending_target_store_id = to_store.id
            p.dispatch_group_id = group_obj.id if group_obj else None
            p.dispatch_group = group_obj
            p.current_state = new_state
            p.current_storage_responsible = clean_responsible
            p.updated_at = now_utc

            ev = PassportEvent(
                passport_id=p.id,
                dispatch_group_id=group_obj.id if group_obj else None,
                event_type=PassportEventType.DISPATCH.value,
                state_snapshot=new_state,
                product_type_snapshot=p.current_product_type,
                product_name_snapshot=product.name,
                barcode_qr_snapshot=f"{product.barcode} / {p.qr_payload}",
                qty_snapshot=p.current_qty,
                qty_delta=Decimal("0.000"),
                batch_number_snapshot=p.batch_number,
                production_date_snapshot=p.production_date,
                storage_responsible_snapshot=clean_responsible,
                registered_at=now_utc,
                operator_id=actor.id,
                operator_name_snapshot=actor.full_name,
                to_location_name=to_store.name,
                to_store_id=to_store.id,
                from_location_name=from_store.name,
                from_store_id=from_store.id,
                balance_before_store=bal_before,
                balance_after_store=bal_after,
                fifo_bypassed=fifo_bypassed,
                recommended_passport_code=recommended_code,
                state_changed_from=state_changed_from,
                notes=(
                    f"{group_obj.group_code}: " if group_obj else ""
                )
                + f"Отправка партии № {p.passport_code} ({fmt_qty(send_qty)} {unit_name}) → {to_store.name}",
                custom_attributes={},
            )
            db.add(ev)
            dispatched_ids.append(p.id)
        else:
            # Частичное отделение или отправка остатка уже дробившейся партии
            while True:
                p.child_seq = (p.child_seq or 0) + 1
                child_code = f"{p.passport_code}.{p.child_seq}"
                exists = (
                    await db.execute(select(Passport.id).where(Passport.passport_code == child_code))
                ).scalar_one_or_none()
                if not exists:
                    break

            child_qr = f"PKZ:{child_code}"
            child_lineage = f"{p.lineage_path or p.passport_code}.{p.child_seq}"
            root_id = p.root_passport_id or p.id

            p.current_qty = max(Decimal("0.000"), p.current_qty - send_qty)
            if p.current_qty == Decimal("0.000"):
                p.status = PassportStatus.DEPLETED.value
            p.updated_at = now_utc

            split_ev = PassportEvent(
                passport_id=p.id,
                dispatch_group_id=group_obj.id if group_obj else None,
                event_type=PassportEventType.SPLIT_OUT.value,
                state_snapshot=p.current_state,
                product_type_snapshot=p.current_product_type,
                product_name_snapshot=product.name,
                barcode_qr_snapshot=f"{product.barcode} / {p.qr_payload}",
                qty_snapshot=p.current_qty,
                qty_delta=-send_qty,
                batch_number_snapshot=p.batch_number,
                production_date_snapshot=p.production_date,
                storage_responsible_snapshot=clean_responsible,
                registered_at=now_utc,
                operator_id=actor.id,
                operator_name_snapshot=actor.full_name,
                to_location_name=f"{to_store.name} (выделен № {child_code})",
                to_store_id=to_store.id,
                from_location_name=from_store.name,
                from_store_id=from_store.id,
                balance_before_store=bal_before,
                balance_after_store=bal_after,
                fifo_bypassed=fifo_bypassed,
                recommended_passport_code=recommended_code,
                state_changed_from=None,
                notes=f"Отделена партия № {child_code} ({fmt_qty(send_qty)} {unit_name}) для отправки → {to_store.name}",
                custom_attributes={},
            )
            db.add(split_ev)

            child_p = Passport(
                passport_code=child_code,
                lineage_path=child_lineage,
                qr_payload=child_qr,
                root_passport_id=root_id,
                parent_passport_id=p.id,
                processing_act_id=None,
                dispatch_group_id=group_obj.id if group_obj else None,
                child_seq=0,
                product_id=product.id,
                batch_number=p.batch_number,
                production_date=p.production_date,
                current_state=new_state,
                current_product_type=p.current_product_type,
                initial_qty=send_qty,
                current_qty=send_qty,
                current_store_id=from_store.id,
                pending_target_store_id=to_store.id,
                current_storage_responsible=clean_responsible,
                status=PassportStatus.IN_TRANSIT.value,
                custom_attributes={},
                created_by_operator_id=actor.id,
                arrived_at_store_at=now_utc,
                created_at=now_utc,
                updated_at=now_utc,
            )
            db.add(child_p)
            await db.flush()

            state_changed = p.current_state != new_state
            child_disp_ev = PassportEvent(
                passport_id=child_p.id,
                dispatch_group_id=group_obj.id if group_obj else None,
                event_type=PassportEventType.DISPATCH.value,
                state_snapshot=new_state,
                product_type_snapshot=p.current_product_type,
                product_name_snapshot=product.name,
                barcode_qr_snapshot=f"{product.barcode} / {child_qr}",
                qty_snapshot=send_qty,
                qty_delta=Decimal("0.000"),
                batch_number_snapshot=p.batch_number,
                production_date_snapshot=p.production_date,
                storage_responsible_snapshot=clean_responsible,
                registered_at=now_utc,
                operator_id=actor.id,
                operator_name_snapshot=actor.full_name,
                to_location_name=to_store.name,
                to_store_id=to_store.id,
                from_location_name=from_store.name,
                from_store_id=from_store.id,
                balance_before_store=bal_before,
                balance_after_store=bal_after,
                fifo_bypassed=fifo_bypassed,
                recommended_passport_code=recommended_code,
                state_changed_from=p.current_state if state_changed else None,
                notes=(
                    f"{group_obj.group_code}: " if group_obj else ""
                )
                + f"Отправка дочерней партии № {child_code} (источник № {p.passport_code})",
                custom_attributes={},
            )
            db.add(child_disp_ev)
            dispatched_ids.append(child_p.id)

    await db.commit()

    dg_brief: DispatchGroupBrief | None = None
    if group_obj:
        fresh_dg = (
            await db.execute(
                select(DispatchGroup)
                .where(DispatchGroup.id == group_obj.id)
                .options(
                    selectinload(DispatchGroup.from_store),
                    selectinload(DispatchGroup.to_store),
                    selectinload(DispatchGroup.created_by),
                    selectinload(DispatchGroup.passports),
                )
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        dg_brief = serialize_dispatch_group(fresh_dg)

    dispatched_reads: list[PassportRead] = [
        serialize_passport(await get_passport_by_id(db, pid)) for pid in dispatched_ids
    ]

    return DispatchGroupResult(
        dispatch_group=dg_brief,
        dispatched_passports=dispatched_reads,
        total_items=len(dispatched_reads),
        total_qty=total_qty,
    )


async def accept_dispatch_group(
    db: AsyncSession, actor: User, group_id: uuid.UUID, data: DispatchGroupAcceptCreate
) -> DispatchGroupAcceptResult:
    """
    Атомарная групповая приемка нескольких партий из группы отправки DispatchGroup:
    - Проверяет право can_inbound и доступ к целевому складу группы.
    - Позволяет скорректировать фактический вес и состояние каждой принимаемой строки.
    - Обновляет статус группы (ACCEPTED или PARTIALLY_ACCEPTED).
    """
    if not actor.has_permission("can_inbound"):
        raise PermissionDeniedError("Нет прав на выполнение приемки (can_inbound)")

    dg = (
        await db.execute(
            select(DispatchGroup)
            .where(DispatchGroup.id == group_id)
            .options(
                selectinload(DispatchGroup.from_store),
                selectinload(DispatchGroup.to_store),
                selectinload(DispatchGroup.created_by),
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if not dg:
        raise NotFoundError("Группа отправки не найдена")

    if not actor.has_store_access(dg.to_store_id):
        raise PermissionDeniedError("Нет доступа к целевому складу для приемки группы")

    to_store = (
        await db.execute(select(Store).where(Store.id == dg.to_store_id))
    ).scalar_one()

    pending_stmt = (
        select(Passport)
        .where(
            Passport.dispatch_group_id == dg.id,
            Passport.status == PassportStatus.IN_TRANSIT.value,
        )
        .options(
            selectinload(Passport.parent_passport),
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
        )
        .with_for_update()
    )
    pending_passports = list((await db.execute(pending_stmt)).scalars().all())
    if not pending_passports:
        raise BadRequestError("В этой группе отправки нет партий, ожидающих приемки.")

    pending_by_id = {p.id: p for p in pending_passports}
    accept_plan: list[tuple[Passport, Decimal, str]] = []

    if data.items:
        seen_ids: set[uuid.UUID] = set()
        for item in data.items:
            if item.passport_id in seen_ids:
                raise BadRequestError("Дублирующийся паспорт в списке приемки группы.")
            seen_ids.add(item.passport_id)
            p = pending_by_id.get(item.passport_id)
            if not p:
                raise BadRequestError(
                    "Один из выбранных паспортов не относится к этой группе или уже принят."
                )
            prod = p.product
            if prod and prod.base_unit and prod.base_unit.code == "pcs" and (
                item.actual_qty % 1 != 0 or item.actual_qty <= Decimal("0")
            ):
                raise BadRequestError(
                    f"Для штучного товара «{prod.name}» количество должно быть строго целым числом."
                )
            new_state = (item.state or "").strip() or p.current_state
            accept_plan.append((p, item.actual_qty, new_state))
    else:
        for p in pending_passports:
            accept_plan.append((p, p.current_qty, p.current_state))

    now_utc = datetime.now(timezone.utc)
    clean_responsible = data.storage_responsible.strip()
    new_status = (
        PassportStatus.IN_PRODUCTION.value
        if to_store.store_type == StoreType.PRODUCTION.value
        else PassportStatus.IN_STOCK.value
    )

    running_target_bal: dict[uuid.UUID, Decimal] = {}
    accepted_ids: list[uuid.UUID] = []

    for p, new_qty, new_state in accept_plan:
        product = p.product
        orig_store = p.current_store
        if product.id not in running_target_bal:
            running_target_bal[product.id] = await calc_store_product_balance(
                db, to_store.id, product.id
            )
        bal_before = running_target_bal[product.id]
        bal_after = bal_before + new_qty
        running_target_bal[product.id] = bal_after

        old_state = p.current_state
        state_changed_from = old_state if old_state != new_state else None
        qty_delta = new_qty - p.current_qty

        p.current_store_id = to_store.id
        p.current_store = to_store
        p.pending_target_store_id = None
        p.pending_target_store = None
        p.arrived_at_store_at = now_utc
        p.status = new_status
        p.current_state = new_state
        p.current_qty = new_qty
        p.current_storage_responsible = clean_responsible
        p.updated_at = now_utc

        ev = PassportEvent(
            passport_id=p.id,
            dispatch_group_id=dg.id,
            event_type=PassportEventType.ACCEPT_RECEIPT.value,
            state_snapshot=new_state,
            product_type_snapshot=p.current_product_type,
            product_name_snapshot=product.name,
            barcode_qr_snapshot=f"{product.barcode} / {p.qr_payload}",
            qty_snapshot=new_qty,
            qty_delta=qty_delta,
            batch_number_snapshot=p.batch_number,
            production_date_snapshot=p.production_date,
            storage_responsible_snapshot=clean_responsible,
            registered_at=now_utc,
            operator_id=actor.id,
            operator_name_snapshot=actor.full_name,
            to_location_name=to_store.name,
            to_store_id=to_store.id,
            from_location_name=orig_store.name if orig_store else dg.from_store.name,
            from_store_id=orig_store.id if orig_store else dg.from_store_id,
            balance_before_store=bal_before,
            balance_after_store=bal_after,
            state_changed_from=state_changed_from,
            notes=data.notes or f"Групповая приемка ({dg.group_code})",
            custom_attributes={},
        )
        db.add(ev)
        accepted_ids.append(p.id)

    await db.flush()
    await _sync_dispatch_group_status(db, dg.id)
    await db.commit()

    fresh_dg = (
        await db.execute(
            select(DispatchGroup)
            .where(DispatchGroup.id == dg.id)
            .options(
                selectinload(DispatchGroup.from_store),
                selectinload(DispatchGroup.to_store),
                selectinload(DispatchGroup.created_by),
                selectinload(DispatchGroup.passports),
            )
            .execution_options(populate_existing=True)
        )
    ).scalar_one()

    accepted_reads = [
        serialize_passport(await get_passport_by_id(db, pid)) for pid in accepted_ids
    ]

    return DispatchGroupAcceptResult(
        dispatch_group=serialize_dispatch_group(fresh_dg),
        accepted_passports=accepted_reads,
        accepted_count=len(accepted_reads),
    )
