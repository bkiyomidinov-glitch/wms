from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import (
    DomainValidationError,
    NotFoundError,
    PermissionDeniedError,
)
from app.domain.enums import PassportStatus, UserRole
from app.models.passport import DispatchGroup, Passport, PassportEvent, ProcessingAct
from app.models.product import Product
from app.models.user import User
from app.schemas.passport import (
    DispatchGroupBrief,
    EarlierPassportBrief,
    PassportEventRead,
    PassportRead,
    PriorityHintRead,
    ProcessingActRead,
)


def fmt_qty(value: Decimal | float | int | None) -> str:
    """Форматирует число без лишних нулей после запятой (100.000 -> 100, 198.500 -> 198.5)."""
    if value is None:
        return "0"
    dec = Decimal(str(value))
    normalized = dec.normalize()
    text = format(normalized, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text or "0"


def serialize_event(ev: PassportEvent) -> PassportEventRead:
    return PassportEventRead(
        id=ev.id,
        passport_id=ev.passport_id,
        dispatch_group_id=getattr(ev, "dispatch_group_id", None),
        event_type=ev.event_type,
        state_snapshot=ev.state_snapshot,
        product_type_snapshot=ev.product_type_snapshot,
        product_name_snapshot=ev.product_name_snapshot,
        barcode_qr_snapshot=ev.barcode_qr_snapshot,
        qty_snapshot=ev.qty_snapshot,
        qty_delta=ev.qty_delta,
        batch_number_snapshot=ev.batch_number_snapshot,
        production_date_snapshot=ev.production_date_snapshot,
        storage_responsible_snapshot=ev.storage_responsible_snapshot,
        registered_at=ev.registered_at,
        operator_id=ev.operator_id,
        operator_name_snapshot=ev.operator_name_snapshot,
        to_location_name=ev.to_location_name,
        to_store_id=ev.to_store_id,
        from_location_name=ev.from_location_name,
        from_store_id=ev.from_store_id,
        balance_before_store=ev.balance_before_store,
        balance_after_store=ev.balance_after_store,
        fifo_bypassed=getattr(ev, "fifo_bypassed", False),
        recommended_passport_code=getattr(ev, "recommended_passport_code", None),
        state_changed_from=ev.state_changed_from,
        notes=ev.notes,
        custom_attributes=ev.custom_attributes or {},
    )


def serialize_act(act: ProcessingAct) -> ProcessingActRead:
    src_p = act.__dict__.get("source_passport")
    src_prod = src_p.__dict__.get("product") if src_p else None
    return ProcessingActRead(
        id=act.id,
        act_code=act.act_code,
        source_passport_id=act.source_passport_id,
        source_passport_code=src_p.passport_code if src_p else None,
        source_product_name=src_prod.name if src_prod else None,
        store_id=act.store_id,
        store_name=act.store.name if act.store else None,
        target_store_id=act.target_store_id,
        target_store_name=act.target_store.name if act.target_store else None,
        performed_by_id=act.performed_by_id,
        performed_by_name=act.performed_by.full_name if act.performed_by else None,
        performed_at=act.performed_at,
        input_qty=act.input_qty,
        output_qty=act.output_qty,
        loss_qty=act.loss_qty,
        loss_percent=act.loss_percent,
        loss_reason=getattr(act, "loss_reason", None),
        notes=act.notes,
        created_at=act.created_at,
    )


def serialize_dispatch_group(dg: DispatchGroup) -> DispatchGroupBrief:
    from_store = dg.__dict__.get("from_store")
    to_store = dg.__dict__.get("to_store")
    created_by = dg.__dict__.get("created_by")
    items = dg.__dict__.get("passports") or []
    total_items = len(items)
    pending_items = sum(
        1 for item in items if getattr(item, "status", None) == PassportStatus.IN_TRANSIT.value
    )
    return DispatchGroupBrief(
        id=dg.id,
        group_code=dg.group_code,
        from_store_id=dg.from_store_id,
        from_store_name=from_store.name if from_store else "Склад отправления",
        to_store_id=dg.to_store_id,
        to_store_name=to_store.name if to_store else "Целевой склад",
        sent_by_name=created_by.full_name if created_by else "Оператор",
        status=dg.status,
        comment=dg.comment,
        created_at=dg.created_at,
        total_items=total_items,
        pending_items=pending_items,
    )


def serialize_passport(p: Passport, priority_hint: PriorityHintRead | None = None) -> PassportRead:
    events = [serialize_event(ev) for ev in (p.__dict__.get("events") or [])]
    act = serialize_act(p.__dict__.get("processing_act")) if p.__dict__.get("processing_act") else None
    dg_raw = p.__dict__.get("dispatch_group")
    dg_brief = serialize_dispatch_group(dg_raw) if dg_raw else None

    product = p.__dict__.get("product")
    unit_name = "кг"
    if product and getattr(product, "base_unit", None):
        unit_name = product.base_unit.name

    parent_passport = p.__dict__.get("parent_passport")
    parent_code = parent_passport.passport_code if parent_passport else None

    current_store = p.__dict__.get("current_store")
    pending_target_store = p.__dict__.get("pending_target_store")
    created_by = p.__dict__.get("created_by")

    arrived = getattr(p, "arrived_at_store_at", None) or p.created_at
    is_rec = priority_hint.is_recommended_first if priority_hint else False

    return PassportRead(
        id=p.id,
        passport_code=p.passport_code,
        lineage_path=p.lineage_path or p.passport_code,
        qr_payload=p.qr_payload,
        root_passport_id=p.root_passport_id,
        parent_passport_id=p.parent_passport_id,
        parent_passport_code=parent_code,
        processing_act_id=p.processing_act_id,
        dispatch_group_id=getattr(p, "dispatch_group_id", None),
        dispatch_group=dg_brief,
        child_seq=p.child_seq or 0,
        product_id=p.product_id,
        product_name=product.name if product else "Товар",
        product_barcode=product.barcode if product else "",
        product_sku=product.sku if product else "",
        unit_name=unit_name,
        batch_number=p.batch_number,
        production_date=p.production_date,
        current_state=p.current_state,
        current_product_type=p.current_product_type,
        initial_qty=p.initial_qty or p.current_qty,
        current_qty=p.current_qty,
        current_store_id=p.current_store_id,
        current_store_name=current_store.name if current_store else "Склад",
        current_store_type=current_store.store_type if current_store else "OTHER",
        pending_target_store_id=p.pending_target_store_id,
        pending_target_store_name=pending_target_store.name if pending_target_store else None,
        current_storage_responsible=p.current_storage_responsible,
        status=p.status,
        custom_attributes=p.custom_attributes or {},
        created_by_operator_id=p.created_by_operator_id,
        created_by_operator_name=created_by.full_name if created_by else None,
        arrived_at_store_at=arrived,
        is_recommended_first=is_rec,
        priority_hint=priority_hint,
        created_at=p.created_at,
        updated_at=p.updated_at,
        events=events,
        processing_act=act,
    )


async def compute_priority_hint(
    db: AsyncSession, passport: Passport
) -> PriorityHintRead:
    """
    Для заданных store_id, product_id и state среди всех активных паспортов
    (status IN ('IN_STOCK', 'IN_PRODUCTION') и current_qty > 0) сортирует строго по:
    1. production_date ASC (самая ранняя дата изготовления — первая).
    2. arrived_at_store_at ASC (самое раннее поступление на этот склад).
    3. passport_code ASC (стабильный tie-breaker).
    Первая партия в этом списке помечается как is_recommended_first = true.
    """
    if passport.status not in (PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value) or passport.current_qty <= Decimal("0.000"):
        return PriorityHintRead(is_recommended_first=False, earlier_passport=None)

    stmt = (
        select(Passport)
        .where(
            Passport.current_store_id == passport.current_store_id,
            Passport.product_id == passport.product_id,
            Passport.current_state == passport.current_state,
            Passport.status.in_([PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value]),
            Passport.current_qty > Decimal("0.000"),
        )
        .options(
            selectinload(Passport.product).selectinload(Product.base_unit)
        )
        .order_by(
            Passport.production_date.asc(),
            Passport.arrived_at_store_at.asc(),
            Passport.passport_code.asc(),
        )
    )
    res = await db.execute(stmt)
    batches = list(res.scalars().all())

    if not batches:
        return PriorityHintRead(is_recommended_first=True, earlier_passport=None)

    earliest = batches[0]
    if earliest.id == passport.id:
        return PriorityHintRead(is_recommended_first=True, earlier_passport=None)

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
    return PriorityHintRead(is_recommended_first=False, earlier_passport=earlier_brief)


async def get_passport_by_code_or_id(
    db: AsyncSession, identifier: str
) -> Passport:
    id_clean = identifier.strip()
    target_uuid = None
    try:
        target_uuid = uuid.UUID(id_clean)
    except (ValueError, TypeError):
        pass

    options = [
        selectinload(Passport.product).selectinload(Product.base_unit),
        selectinload(Passport.current_store),
        selectinload(Passport.pending_target_store),
        selectinload(Passport.created_by),
        selectinload(Passport.parent_passport),
        selectinload(Passport.events),
        selectinload(Passport.processing_act).selectinload(ProcessingAct.store),
        selectinload(Passport.processing_act).selectinload(ProcessingAct.target_store),
        selectinload(Passport.processing_act).selectinload(ProcessingAct.performed_by),
        selectinload(Passport.processing_act)
        .selectinload(ProcessingAct.source_passport)
        .selectinload(Passport.product),
        selectinload(Passport.dispatch_group).selectinload(DispatchGroup.from_store),
        selectinload(Passport.dispatch_group).selectinload(DispatchGroup.to_store),
        selectinload(Passport.dispatch_group).selectinload(DispatchGroup.created_by),
        selectinload(Passport.dispatch_group).selectinload(DispatchGroup.passports),
    ]

    if target_uuid:
        stmt = (
            select(Passport)
            .where(Passport.id == target_uuid)
            .options(*options)
            .execution_options(populate_existing=True)
        )
        p = (await db.execute(stmt)).scalar_one_or_none()
        if p:
            return p

    clean_code = id_clean
    if clean_code.upper().startswith("PKZ:"):
        clean_code = clean_code[4:].strip()

    stmt = (
        select(Passport)
        .where(
            or_(
                Passport.passport_code == clean_code,
                Passport.passport_code.ilike(clean_code),
                Passport.qr_payload == f"PKZ:{clean_code}",
                Passport.qr_payload == id_clean,
            )
        )
        .options(*options)
        .execution_options(populate_existing=True)
    )
    p = (await db.execute(stmt)).scalars().first()
    if not p:
        raise NotFoundError(f"Паспорт «{identifier}» не найден")
    return p


async def calc_store_product_balance(
    db: AsyncSession, store_id: uuid.UUID, product_id: uuid.UUID
) -> Decimal:
    """Вычисляет фактический остаток товара на складе по активным паспортам (IN_STOCK, IN_PRODUCTION)."""
    res = await db.execute(
        select(func.coalesce(func.sum(Passport.current_qty), 0)).where(
            Passport.current_store_id == store_id,
            Passport.product_id == product_id,
            Passport.status.in_([PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value]),
        )
    )
    val = res.scalar() or 0
    return Decimal(str(val))


async def get_passport_by_id(
    db: AsyncSession, passport_id: uuid.UUID
) -> Passport:
    stmt = (
        select(Passport)
        .where(Passport.id == passport_id)
        .options(
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
            selectinload(Passport.pending_target_store),
            selectinload(Passport.created_by),
            selectinload(Passport.parent_passport),
            selectinload(Passport.events),
            selectinload(Passport.processing_act).selectinload(ProcessingAct.store),
            selectinload(Passport.processing_act).selectinload(ProcessingAct.target_store),
            selectinload(Passport.processing_act).selectinload(ProcessingAct.performed_by),
            selectinload(Passport.processing_act)
            .selectinload(ProcessingAct.source_passport)
            .selectinload(Passport.product),
            selectinload(Passport.dispatch_group).selectinload(DispatchGroup.from_store),
            selectinload(Passport.dispatch_group).selectinload(DispatchGroup.to_store),
            selectinload(Passport.dispatch_group).selectinload(DispatchGroup.created_by),
            selectinload(Passport.dispatch_group).selectinload(DispatchGroup.passports),
        )
        .execution_options(populate_existing=True)
    )
    res = await db.execute(stmt)
    p = res.scalar_one_or_none()
    if not p:
        raise NotFoundError("Паспорт ячейки не найден")
    return p


def get_accessible_store_ids(actor: User) -> list[uuid.UUID]:
    """Возвращает список ID складов, привязанных к сотруднику."""
    ids: list[uuid.UUID] = []
    for s in list(getattr(actor, "stores", []) or []):
        if s.id not in ids:
            ids.append(s.id)
    if getattr(actor, "store_id", None) and actor.store_id not in ids:
        ids.append(actor.store_id)
    return ids


def validate_product_configured_attributes(
    product: Product,
    mode: Literal["INBOUND", "OUTBOUND"],
    submitted: dict[str, Any] | None,
) -> dict[str, Any]:
    """
    Серверная валидация настраиваемых атрибутов карточки товара (`product.configured_attributes`):
    - проверяет обязательность (`is_required`) для mode / BOTH;
    - проверяет типы NUMBER, DATE, SELECT.
    """
    cleaned: dict[str, Any] = dict(submitted or {})
    attrs = getattr(product, "configured_attributes", None) or []

    for attr in attrs:
        if not isinstance(attr, dict):
            continue
        applies_to = str(attr.get("applies_to") or "BOTH").upper()
        if applies_to not in (mode, "BOTH"):
            continue

        key = str(attr.get("key") or "").strip()
        if not key:
            continue
        label = str(attr.get("label") or key)
        field_type = str(attr.get("field_type") or "TEXT").upper()
        is_required = bool(attr.get("is_required", False))

        raw_val = cleaned.get(key)
        is_empty = raw_val is None or (isinstance(raw_val, str) and raw_val.strip() == "")
        if is_empty:
            if is_required:
                raise DomainValidationError(f"Заполните обязательное поле «{label}»")
            continue

        if field_type == "NUMBER":
            if isinstance(raw_val, bool):
                raise DomainValidationError(f"Поле «{label}» должно быть числом")
            try:
                dec = Decimal(str(raw_val).replace(",", ".").strip())
                if not dec.is_finite():
                    raise ValueError("Non-finite number")
            except (InvalidOperation, ValueError) as exc:
                raise DomainValidationError(f"Поле «{label}» должно быть корректным числом") from exc
            cleaned[key] = float(dec) if "." in str(dec) else int(dec) if dec == int(dec) else float(dec)
        elif field_type == "DATE":
            date_str = str(raw_val).strip()
            try:
                date.fromisoformat(date_str)
            except ValueError as exc:
                raise DomainValidationError(
                    f"Поле «{label}» должно содержать корректную дату (ГГГГ-ММ-ДД)"
                ) from exc
            cleaned[key] = date_str
        elif field_type == "SELECT":
            opts = [str(o) for o in (attr.get("options") or [])]
            s_val = str(raw_val).strip()
            if opts and s_val not in opts:
                raise DomainValidationError(
                    f"Недопустимое значение поля «{label}». Допустимые варианты: {', '.join(opts)}"
                )
            cleaned[key] = s_val
        else:
            cleaned[key] = str(raw_val).strip() if isinstance(raw_val, str) else raw_val

    return cleaned


async def search_passport(
    db: AsyncSession, query: str, actor: User | None = None
) -> list[Passport]:
    q = query.strip()
    if not q:
        return []

    clean_code = q
    if q.upper().startswith("PKZ:"):
        clean_code = q[4:].strip()

    stmt = (
        select(Passport)
        .join(Passport.product)
        .where(
            or_(
                Passport.passport_code.ilike(clean_code),
                Passport.lineage_path.ilike(f"%{clean_code}%"),
                Passport.qr_payload.ilike(q),
                Passport.qr_payload.ilike(f"PKZ:{clean_code}"),
                Product.barcode == q,
                Product.name.ilike(f"%{q}%"),
                Passport.batch_number.ilike(f"%{q}%"),
            )
        )
    )
    if actor and actor.role not in (UserRole.SUPER_ADMIN.value, UserRole.DIRECTOR.value):
        accessible_ids = get_accessible_store_ids(actor)
        if not accessible_ids:
            return []
        stmt = stmt.where(
            or_(
                Passport.current_store_id.in_(accessible_ids),
                Passport.pending_target_store_id.in_(accessible_ids),
            )
        )

    stmt = (
        stmt.options(
            selectinload(Passport.parent_passport),
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
            selectinload(Passport.pending_target_store),
            selectinload(Passport.created_by),
            selectinload(Passport.events),
            selectinload(Passport.processing_act),
        )
        .order_by(
            Passport.production_date.asc(),
            Passport.arrived_at_store_at.asc(),
            Passport.passport_code.asc(),
        )
        .limit(30)
    )
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def allocate_dispatch_group_code(db: AsyncSession) -> str:
    """Генерирует следующий последовательный номер групповой отправки вида ОТП-001."""
    res = await db.execute(select(DispatchGroup.group_code))
    existing_codes = list(res.scalars().all())
    max_num = 0
    for code in existing_codes:
        if code and code.startswith("ОТП-"):
            tail = code[4:].strip()
            if tail.isdigit():
                max_num = max(max_num, int(tail))
    candidate_num = max_num + 1
    while True:
        candidate = f"ОТП-{candidate_num:03d}"
        chk = (
            await db.execute(select(DispatchGroup.id).where(DispatchGroup.group_code == candidate))
        ).scalar_one_or_none()
        if not chk:
            return candidate
        candidate_num += 1


def _natural_code_sort_key(code: str) -> tuple:
    return tuple(
        (0, int(part)) if part.isdigit() else (1, part.lower())
        for part in (code or "").replace("-", ".").split(".")
    )


async def search_active_passports(
    db: AsyncSession,
    *,
    store_id: uuid.UUID,
    actor: User,
    q: str | None = None,
    limit: int = 50,
) -> list[Passport]:
    """
    Поиск активных партий на конкретном складе (IN_STOCK, IN_PRODUCTION, qty > 0)
    со строгой сортировкой по релевантности: точный код -> дочерние (q.%) -> префикс -> остальные.
    """
    if not actor.has_store_access(store_id):
        raise PermissionDeniedError("Нет доступа к указанному складу")

    clean_q = (q or "").strip()
    if clean_q.upper().startswith("PKZ:"):
        clean_q = clean_q[4:].strip()

    stmt = (
        select(Passport)
        .join(Passport.product)
        .where(
            Passport.current_store_id == store_id,
            Passport.status.in_([PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value]),
            Passport.current_qty > Decimal("0.000"),
        )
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
        .execution_options(populate_existing=True)
    )
    if clean_q:
        stmt = stmt.where(
            or_(
                Passport.passport_code.ilike(f"%{clean_q}%"),
                Product.name.ilike(f"%{clean_q}%"),
                Product.barcode.ilike(f"%{clean_q}%"),
            )
        )

    rows = list((await db.execute(stmt)).scalars().all())

    if clean_q:
        q_low = clean_q.lower()

        def _relevance_key(p: Passport) -> tuple:
            code = (p.passport_code or "").lower()
            if code == q_low:
                tier = 1
            elif code.startswith(f"{q_low}."):
                tier = 2
            elif code.startswith(q_low):
                tier = 3
            else:
                tier = 4
            return (tier, _natural_code_sort_key(p.passport_code))

        rows.sort(key=_relevance_key)
    else:
        rows.sort(
            key=lambda p: (
                -(p.created_at.timestamp() if p.created_at else 0.0),
                _natural_code_sort_key(p.passport_code),
            )
        )

    return rows[:limit]
