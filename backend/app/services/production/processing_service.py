from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import (
    BadRequestError,
    ConflictError,
    NotFoundError,
    PermissionDeniedError,
)
from app.domain.enums import PassportEventType, PassportStatus, StoreType
from app.models.passport import (
    DispatchGroup,
    Passport,
    PassportEvent,
    ProcessingAct,
    ProcessingActInput,
)
from app.models.product import Product
from app.models.store import Store
from app.models.user import User
from app.schemas.passport import PassportProcessCreate
from app.services.production.common import (
    allocate_dispatch_group_code,
    calc_store_product_balance,
    compute_priority_hint,
    fmt_qty,
    get_passport_by_code_or_id,
    get_passport_by_id,
    serialize_act,
    serialize_dispatch_group,
    serialize_passport,
)


async def _allocate_act_code(db: AsyncSession, passport_code: str) -> str:
    """Генерирует уникальный номер акта переработки вида АКТ-<код>-<N>."""
    idx = 1
    while True:
        candidate = f"АКТ-{passport_code}-{idx}"
        exists = await db.execute(
            select(ProcessingAct.id).where(ProcessingAct.act_code == candidate)
        )
        if not exists.scalar_one_or_none():
            return candidate
        idx += 1


async def _allocate_child_code(db: AsyncSession, source: Passport) -> tuple[str, int]:
    """Инкрементирует child_seq исходной партии и подбирает свободный код вида X.N."""
    while True:
        source.child_seq = (source.child_seq or 0) + 1
        seq = source.child_seq
        candidate = f"{source.passport_code}.{seq}"
        exists = await db.execute(
            select(Passport.id).where(Passport.passport_code == candidate)
        )
        if not exists.scalar_one_or_none():
            return candidate, seq


async def process_passport(
    db: AsyncSession,
    actor: User,
    source_passport_id: uuid.UUID | str,
    data: PassportProcessCreate,
) -> dict[str, Any]:
    """
    Универсальная переработка партии (1 -> N на любую глубину: 1 -> 1.1, 1.2 -> 1.1.1).
    - Работает на любом складе/в цехе при наличии права can_process и доступа к складу.
    - Поддерживает частичную или полную переработку input_qty.
    - Требует явного ручного указания потерь loss_qty с жестким контролем баланса.
    - Статус PROCESSED присваивается только при полном исчерпании остатка (current_qty == 0).
    """
    if not actor.has_permission("can_process"):
        raise PermissionDeniedError("Нет прав на проведение переработки (can_process)")

    resolved = await get_passport_by_code_or_id(db, str(source_passport_id))

    stmt = (
        select(Passport)
        .where(Passport.id == resolved.id)
        .options(
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
        )
        .with_for_update()
    )
    source = (await db.execute(stmt)).scalar_one_or_none()
    if not source:
        raise NotFoundError("Сырьевой паспорт не найден")

    if not actor.has_store_access(source.current_store_id):
        raise PermissionDeniedError("Нет доступа к складу исходной партии")

    source_store = (
        await db.execute(select(Store).where(Store.id == source.current_store_id))
    ).scalar_one()

    if source.status == PassportStatus.PROCESSED.value:
        raise ConflictError(
            f"Партия № {source.passport_code} уже полностью переработана (статус PROCESSED)."
        )

    if source.status not in (
        PassportStatus.IN_STOCK.value,
        PassportStatus.IN_PRODUCTION.value,
    ):
        raise BadRequestError(
            f"Переработка возможна только для активной партии на складе или в цехе. Текущий статус: {source.status}."
        )

    if source.current_qty <= Decimal("0"):
        raise BadRequestError(
            f"Остаток партии № {source.passport_code} равен 0. Переработка невозможна."
        )

    source_product = source.product
    source_unit = (
        source_product.base_unit.name
        if (source_product and source_product.base_unit)
        else "кг"
    )
    source_unit_code = (
        source_product.base_unit.code
        if (source_product and source_product.base_unit)
        else "kg"
    )

    input_qty = data.input_qty if data.input_qty is not None else source.current_qty
    if input_qty <= Decimal("0"):
        raise BadRequestError("Количество сырья для переработки должно быть больше 0.")
    if input_qty > source.current_qty:
        raise BadRequestError(
            f"Запрошено списание {fmt_qty(input_qty)} {source_unit}, но доступный остаток "
            f"партии № {source.passport_code} составляет {fmt_qty(source.current_qty)} {source_unit}."
        )
    if source_unit_code == "pcs" and input_qty % 1 != 0:
        raise BadRequestError(
            f"Для штучного товара «{source_product.name}» количество в переработку должно быть целым числом."
        )

    stores_cache: dict[uuid.UUID, Store] = {source_store.id: source_store}

    async def _get_store(store_id: uuid.UUID) -> Store:
        if store_id in stores_cache:
            return stores_cache[store_id]
        st = (await db.execute(select(Store).where(Store.id == store_id))).scalar_one_or_none()
        if not st:
            raise NotFoundError("Целевой склад выпуска продукции не найден")
        stores_cache[store_id] = st
        return st

    explicit_mode = "mode" in data.model_fields_set
    legacy_target_specified = (
        data.target_store_id is not None
        or data.default_target_store_id is not None
        or any(item.target_store_id is not None for item in data.outputs)
    )

    if explicit_mode:
        effective_mode = data.mode
    elif legacy_target_specified:
        effective_mode = "LEGACY_MIXED"
    else:
        effective_mode = "KEEP_ON_STORE"

    if effective_mode == "PROCESS_AND_DISPATCH":
        dest_id = data.target_store_id or data.default_target_store_id
        if not dest_id:
            raise BadRequestError(
                "В режиме «Переработка и отправка» выберите целевой склад назначения."
            )
        dispatch_target_store = await _get_store(dest_id)
        if dispatch_target_store.id == source_store.id:
            raise BadRequestError(
                "В режиме «Переработка и отправка» целевой склад должен отличаться от текущего склада партии."
            )
        default_target_store = dispatch_target_store
    elif effective_mode == "KEEP_ON_STORE":
        default_target_store = source_store
    else:
        default_target_store = (
            await _get_store(data.default_target_store_id)
            if data.default_target_store_id
            else source_store
        )

    resolved_outputs: list[tuple[Any, Product, Store]] = []
    for item in data.outputs:
        out_prod = (
            await db.execute(
                select(Product)
                .where(Product.id == item.product_id)
                .options(selectinload(Product.base_unit))
            )
        ).scalar_one_or_none()
        if not out_prod:
            raise NotFoundError(f"Товар для выхода {item.product_id} не найден")
        if out_prod.base_unit and out_prod.base_unit.code == "pcs" and (
            item.qty % 1 != 0 or item.qty <= 0
        ):
            raise BadRequestError(
                f"Для штучного товара «{out_prod.name}» количество должно быть строго целым числом."
            )
        if effective_mode in ("KEEP_ON_STORE", "PROCESS_AND_DISPATCH"):
            item_store = default_target_store
        else:
            item_store = (
                await _get_store(item.target_store_id)
                if item.target_store_id
                else default_target_store
            )
        resolved_outputs.append((item, out_prod, item_store))

    output_qty = sum((item.qty for item, _, _ in resolved_outputs), Decimal("0"))
    loss_qty = data.loss_qty
    if loss_qty < Decimal("0"):
        raise BadRequestError("Потери при переработке не могут быть отрицательными.")

    src_unit_id = source_product.base_unit_id if source_product else None
    same_unit_all = src_unit_id is not None and all(
        op.base_unit_id == src_unit_id for _, op, _ in resolved_outputs
    )
    if same_unit_all:
        total_accounted = output_qty + loss_qty
        diff = input_qty - total_accounted
        if abs(diff) > Decimal("0.001"):
            if diff > Decimal("0"):
                raise BadRequestError(
                    f"Сумма выхода продукции ({fmt_qty(output_qty)} {source_unit}) и потерь ({fmt_qty(loss_qty)} {source_unit}) "
                    f"не совпадает с входным количеством ({fmt_qty(input_qty)} {source_unit}). "
                    f"Не распределено: {fmt_qty(diff)} {source_unit}."
                )
            raise BadRequestError(
                f"Превышение баланса: выход продукции ({fmt_qty(output_qty)} {source_unit}) и потери ({fmt_qty(loss_qty)} {source_unit}) "
                f"превышают взятое в переработку количество ({fmt_qty(input_qty)} {source_unit}) на {fmt_qty(abs(diff))} {source_unit}."
            )
    elif loss_qty > input_qty:
        raise BadRequestError(
            f"Потери ({fmt_qty(loss_qty)} {source_unit}) не могут превышать взятое в переработку количество ({fmt_qty(input_qty)} {source_unit})."
        )

    loss_percent = (
        round((loss_qty / input_qty) * Decimal("100.00"), 2)
        if input_qty > Decimal("0")
        else Decimal("0.00")
    )

    act_code = await _allocate_act_code(db, source.passport_code)
    now_utc = datetime.now(timezone.utc)
    clean_responsible = data.storage_responsible.strip()
    clean_loss_reason = (data.loss_reason or "").strip() or None
    act_target_store = resolved_outputs[0][2] if resolved_outputs else default_target_store

    act = ProcessingAct(
        act_code=act_code,
        source_passport_id=source.id,
        store_id=source_store.id,
        target_store_id=act_target_store.id,
        performed_by_id=actor.id,
        performed_at=now_utc,
        input_qty=input_qty,
        output_qty=output_qty,
        loss_qty=loss_qty,
        loss_percent=loss_percent,
        loss_reason=clean_loss_reason,
        notes=data.notes,
        created_at=now_utc,
    )
    db.add(act)
    await db.flush()

    db.add(
        ProcessingActInput(
            processing_act_id=act.id,
            passport_id=source.id,
            input_qty=input_qty,
            created_at=now_utc,
        )
    )

    priority_hint = await compute_priority_hint(db, source)
    fifo_bypassed = False
    recommended_code = None
    if not priority_hint.is_recommended_first and priority_hint.earlier_passport:
        fifo_bypassed = True
        recommended_code = priority_hint.earlier_passport.passport_code

    balance_before_src = await calc_store_product_balance(db, source_store.id, source_product.id)
    balance_after_src = max(Decimal("0.000"), balance_before_src - input_qty)

    remaining_src_qty = max(Decimal("0.000"), source.current_qty - input_qty)
    source.current_qty = remaining_src_qty
    if remaining_src_qty == Decimal("0.000"):
        source.status = PassportStatus.PROCESSED.value
    if source.processing_act_id is None:
        source.processing_act_id = act.id
    source.updated_at = now_utc

    dispatch_group_obj: DispatchGroup | None = None
    if effective_mode == "PROCESS_AND_DISPATCH" and len(resolved_outputs) >= 2:
        dg_code = await allocate_dispatch_group_code(db)
        dispatch_group_obj = DispatchGroup(
            group_code=dg_code,
            from_store_id=source_store.id,
            to_store_id=default_target_store.id,
            created_by_id=actor.id,
            status="IN_TRANSIT",
            comment=f"Автоотправка после переработки ({act_code})",
            created_at=now_utc,
        )
        db.add(dispatch_group_obj)
        await db.flush()

    child_passports: list[Passport] = []
    default_prod_date = data.production_date or source.production_date
    default_batch_num = (data.batch_number or "").strip() or source.batch_number
    root_id = source.root_passport_id or source.id

    for item, out_prod, item_store in resolved_outputs:
        child_code, child_seq = await _allocate_child_code(db, source)
        child_qr = f"PKZ:{child_code}"
        child_lineage = f"{source.lineage_path or source.passport_code}.{child_seq}"
        item_prod_date = item.production_date or default_prod_date
        item_batch_num = (item.batch_number or "").strip() or default_batch_num
        item_product_type = (item.product_type or "").strip() or "Готовая продукция"

        same_store = item_store.id == source_store.id
        if effective_mode == "KEEP_ON_STORE":
            immediate_receive = True
        elif effective_mode == "PROCESS_AND_DISPATCH":
            immediate_receive = False
        else:
            immediate_receive = same_store or data.direct_receive

        if immediate_receive:
            child_status = (
                PassportStatus.IN_PRODUCTION.value
                if item_store.store_type == StoreType.PRODUCTION.value
                else PassportStatus.IN_STOCK.value
            )
            child_store_id = item_store.id
            child_pending_store_id = None
            to_name = item_store.name
        else:
            child_status = PassportStatus.IN_TRANSIT.value
            child_store_id = source_store.id
            child_pending_store_id = item_store.id
            to_name = f"{item_store.name} (В пути)"

        bal_target_before = await calc_store_product_balance(db, item_store.id, out_prod.id)
        bal_target_after = bal_target_before + (item.qty if immediate_receive else Decimal("0.000"))

        child_p = Passport(
            passport_code=child_code,
            lineage_path=child_lineage,
            qr_payload=child_qr,
            root_passport_id=root_id,
            parent_passport_id=source.id,
            processing_act_id=act.id,
            dispatch_group_id=dispatch_group_obj.id if dispatch_group_obj else None,
            child_seq=0,
            product_id=out_prod.id,
            batch_number=item_batch_num,
            production_date=item_prod_date,
            current_state=item.state.strip(),
            current_product_type=item_product_type,
            initial_qty=item.qty,
            current_qty=item.qty,
            current_store_id=child_store_id,
            pending_target_store_id=child_pending_store_id,
            current_storage_responsible=clean_responsible,
            status=child_status,
            custom_attributes=item.custom_attributes or {},
            created_by_operator_id=actor.id,
            arrived_at_store_at=now_utc,
            created_at=now_utc,
            updated_at=now_utc,
        )
        db.add(child_p)
        await db.flush()

        if effective_mode == "PROCESS_AND_DISPATCH":
            produce_ev = PassportEvent(
                passport_id=child_p.id,
                event_type=PassportEventType.PROCESSING_PRODUCE.value,
                state_snapshot=item.state.strip(),
                product_type_snapshot=item_product_type,
                product_name_snapshot=out_prod.name,
                barcode_qr_snapshot=f"{out_prod.barcode} / {child_qr}",
                qty_snapshot=item.qty,
                qty_delta=item.qty,
                batch_number_snapshot=item_batch_num,
                production_date_snapshot=item_prod_date,
                storage_responsible_snapshot=clean_responsible,
                registered_at=now_utc,
                operator_id=actor.id,
                operator_name_snapshot=actor.full_name,
                to_location_name=source_store.name,
                to_store_id=source_store.id,
                from_location_name=f"Акт переработки {act_code} ({source_store.name})",
                from_store_id=source_store.id,
                balance_before_store=balance_before_src,
                balance_after_store=balance_after_src,
                state_changed_from=None,
                notes=f"Выпуск из партии № {source.passport_code} ({source_product.name})",
                custom_attributes=item.custom_attributes or {},
            )
            dispatch_ev = PassportEvent(
                passport_id=child_p.id,
                dispatch_group_id=dispatch_group_obj.id if dispatch_group_obj else None,
                event_type=PassportEventType.DISPATCH.value,
                state_snapshot=item.state.strip(),
                product_type_snapshot=item_product_type,
                product_name_snapshot=out_prod.name,
                barcode_qr_snapshot=f"{out_prod.barcode} / {child_qr}",
                qty_snapshot=item.qty,
                qty_delta=Decimal("0.000"),
                batch_number_snapshot=item_batch_num,
                production_date_snapshot=item_prod_date,
                storage_responsible_snapshot=clean_responsible,
                registered_at=now_utc,
                operator_id=actor.id,
                operator_name_snapshot=actor.full_name,
                to_location_name=item_store.name,
                to_store_id=item_store.id,
                from_location_name=source_store.name,
                from_store_id=source_store.id,
                balance_before_store=bal_target_before,
                balance_after_store=bal_target_before,
                state_changed_from=None,
                notes=f"Отправка после переработки ({act_code}): {source_store.name} → {item_store.name}",
                custom_attributes=item.custom_attributes or {},
            )
            db.add(produce_ev)
            db.add(dispatch_ev)
        else:
            child_event = PassportEvent(
                passport_id=child_p.id,
                event_type=PassportEventType.PROCESSING_PRODUCE.value,
                state_snapshot=item.state.strip(),
                product_type_snapshot=item_product_type,
                product_name_snapshot=out_prod.name,
                barcode_qr_snapshot=f"{out_prod.barcode} / {child_qr}",
                qty_snapshot=item.qty,
                qty_delta=item.qty,
                batch_number_snapshot=item_batch_num,
                production_date_snapshot=item_prod_date,
                storage_responsible_snapshot=clean_responsible,
                registered_at=now_utc,
                operator_id=actor.id,
                operator_name_snapshot=actor.full_name,
                to_location_name=to_name,
                to_store_id=item_store.id,
                from_location_name=f"Акт переработки {act_code} ({source_store.name})",
                from_store_id=source_store.id,
                balance_before_store=bal_target_before,
                balance_after_store=bal_target_after,
                state_changed_from=None,
                notes=f"Выпуск из партии № {source.passport_code} ({source_product.name})",
                custom_attributes=item.custom_attributes or {},
            )
            db.add(child_event)
        child_passports.append(child_p)

    child_codes_str = ", ".join(f"№ {cp.passport_code}" for cp in child_passports)
    loss_suffix = f", причина: {clean_loss_reason}" if clean_loss_reason else ""
    consume_notes = (
        f"Переработано {fmt_qty(input_qty)} {source_unit} -> {child_codes_str}; "
        f"потери: {fmt_qty(loss_qty)} {source_unit} ({fmt_qty(loss_percent)}%{loss_suffix})"
    )

    consume_event = PassportEvent(
        passport_id=source.id,
        event_type=PassportEventType.PROCESSING_CONSUME.value,
        state_snapshot=source.current_state,
        product_type_snapshot=source.current_product_type,
        product_name_snapshot=source_product.name,
        barcode_qr_snapshot=f"{source_product.barcode} / {source.qr_payload}",
        qty_snapshot=remaining_src_qty,
        qty_delta=-input_qty,
        batch_number_snapshot=source.batch_number,
        production_date_snapshot=source.production_date,
        storage_responsible_snapshot=clean_responsible,
        registered_at=now_utc,
        operator_id=actor.id,
        operator_name_snapshot=actor.full_name,
        to_location_name=f"Акт переработки {act_code}",
        to_store_id=source_store.id,
        from_location_name=source_store.name,
        from_store_id=source_store.id,
        balance_before_store=balance_before_src,
        balance_after_store=balance_after_src,
        fifo_bypassed=fifo_bypassed,
        recommended_passport_code=recommended_code,
        state_changed_from=None,
        notes=consume_notes,
        custom_attributes={},
    )
    db.add(consume_event)

    await db.commit()

    act_read = serialize_act(
        (
            await db.execute(
                select(ProcessingAct)
                .where(ProcessingAct.id == act.id)
                .options(
                    selectinload(ProcessingAct.store),
                    selectinload(ProcessingAct.target_store),
                    selectinload(ProcessingAct.performed_by),
                    selectinload(ProcessingAct.source_passport).selectinload(Passport.product),
                )
            )
        ).scalar_one()
    )

    source_read = serialize_passport(await get_passport_by_id(db, source.id))
    children_reads = [
        serialize_passport(await get_passport_by_id(db, cp.id)) for cp in child_passports
    ]
    dg_brief = None
    if dispatch_group_obj:
        fresh_dg = (
            await db.execute(
                select(DispatchGroup)
                .where(DispatchGroup.id == dispatch_group_obj.id)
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

    return {
        "act": act_read,
        "act_id": act_read.id,
        "processing_act_id": act_read.id,
        "act_code": act_read.act_code,
        "input_qty": act_read.input_qty,
        "output_qty": act_read.output_qty,
        "loss_qty": act_read.loss_qty,
        "loss_percent": act_read.loss_percent,
        "loss_reason": act_read.loss_reason,
        "dispatch_group": dg_brief,
        "source_passport": source_read,
        "child_passports": children_reads,
        "created_passports": children_reads,
    }


async def process_boning(
    db: AsyncSession,
    actor: User,
    source_passport_id: uuid.UUID | str,
    data: PassportProcessCreate,
) -> dict[str, Any]:
    """Псевдоним обратной совместимости для универсальной переработки."""
    return await process_passport(
        db, actor=actor, source_passport_id=source_passport_id, data=data
    )
