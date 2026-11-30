from __future__ import annotations

import uuid
from datetime import datetime, timezone, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.domain.enums import PassportEventType, StoreType, UserRole
from app.models.audit_log import AuditLog
from app.models.passport import Passport, PassportEvent
from app.models.product import Product
from app.models.store import Store
from app.models.user import User
from app.schemas.audit import (
    GroupedHistoryResponse,
    HumanHistoryItem,
    HumanHistoryItemDetails,
)


async def record_audit(
    db: AsyncSession,
    *,
    user_id: UUID | None,
    action: str,
    entity: str,
    entity_id: str | UUID | None = None,
    old_value: dict[str, Any] | None = None,
    new_value: dict[str, Any] | None = None,
    payload: dict[str, Any] | None = None,
    ip_address: str | None = None,
) -> AuditLog:
    """Persist an immutable audit log entry inside the current transaction."""
    log = AuditLog(
        user_id=user_id,
        action=action,
        entity=entity,
        entity_id=str(entity_id) if entity_id is not None else None,
        old_value=old_value,
        new_value=new_value,
        payload=payload or {},
        ip_address=ip_address,
    )
    db.add(log)
    return log


def _format_dushanbe_time(dt: datetime) -> str:
    # Dushanbe is UTC+5
    tz_dushanbe = timezone(timedelta(hours=5))
    local_dt = dt.astimezone(tz_dushanbe)
    return local_dt.strftime("%H:%M")


def _format_dushanbe_datetime(dt: datetime) -> str:
    tz_dushanbe = timezone(timedelta(hours=5))
    local_dt = dt.astimezone(tz_dushanbe)
    return local_dt.strftime("%d.%m.%Y, %H:%M")


def _clean_qty_str(val: Decimal | float | int, unit: str = "кг") -> str:
    num = float(val)
    if num.is_integer():
        return f"{int(num)} {unit}"
    formatted = f"{num:.3f}".rstrip("0").rstrip(".")
    return f"{formatted} {unit}"


async def get_user_grouped_history(
    db: AsyncSession, user: User, limit_per_group: int = 500
) -> GroupedHistoryResponse:
    """
    Возвращает личные действия пользователя, строго сгруппированные по складам:
    - ССП
    - Склад сырья
    - Обвалка
    - СГП
    - Система (Входы/Выходы и Справочник)
    """
    # 1. Fetch stores map
    store_stmt = select(Store)
    store_res = await db.execute(store_stmt)
    stores = {s.id: s for s in store_res.scalars().all()}
    store_by_type: dict[str, Store] = {s.store_type: s for s in stores.values() if s.store_type}

    # 2. Fetch user's PassportEvents with product base unit
    ev_stmt = (
        select(PassportEvent)
        .where(PassportEvent.operator_id == user.id)
        .options(
            selectinload(PassportEvent.passport)
            .selectinload(Passport.product)
            .selectinload(Product.base_unit),
            selectinload(PassportEvent.passport).selectinload(Passport.current_store),
            selectinload(PassportEvent.operator),
        )
        .order_by(PassportEvent.registered_at.desc())
        .limit(1000)
    )
    ev_res = await db.execute(ev_stmt)
    passport_events = list(ev_res.scalars().all())

    # 3. Fetch user's AuditLogs (system events, logins, directory edits)
    log_stmt = (
        select(AuditLog)
        .where(AuditLog.user_id == user.id)
        .order_by(AuditLog.created_at.desc())
        .limit(500)
    )
    log_res = await db.execute(log_stmt)
    audit_logs = list(log_res.scalars().all())

    # Initialize groups
    groups: dict[str, list[HumanHistoryItem]] = {
        "SSP_RAW": [],
        "INTERMEDIATE_WAREHOUSE": [],
        "PRODUCTION": [],
        "FGS_WAREHOUSE": [],
        "SYSTEM": [],
    }

    # Map PassportEvents into warehouse groups
    outgoing_event_types = {
        PassportEventType.DISPATCH.value,
        PassportEventType.SPLIT_OUT.value,
        PassportEventType.PROCESSING_CONSUME.value,
        PassportEventType.SHIPMENT.value,
    }
    for ev in passport_events:
        passport = ev.passport
        p_code = passport.passport_code if passport else "—"
        prod = passport.product if passport else None
        unit_name = (
            prod.base_unit.name
            if (prod and getattr(prod, "base_unit", None))
            else "кг"
        )

        # Determine which warehouse this event belongs to based on operation direction
        target_store = stores.get(ev.to_store_id) if ev.to_store_id else None
        source_store = stores.get(ev.from_store_id) if ev.from_store_id else None
        if ev.event_type in outgoing_event_types:
            active_store = source_store or target_store
            loc_fallback = ev.from_location_name or ev.to_location_name
        else:
            active_store = target_store or source_store
            loc_fallback = ev.to_location_name or ev.from_location_name

        store_type_key = (
            active_store.store_type
            if (active_store and active_store.store_type)
            else "SSP_RAW"
        )
        store_display_name = active_store.name if active_store else loc_fallback
        store_code = active_store.code if active_store else None

        qty_str = _clean_qty_str(
            abs(ev.qty_delta) if ev.qty_delta else ev.qty_snapshot,
            unit_name,
        )

        # Human action type and badge
        action_type = "Операция"
        badge_variant = "slate"
        title = f"Партия № {p_code} • {ev.product_name_snapshot} — {qty_str}"

        if ev.event_type == PassportEventType.INITIAL_RECEIPT.value:
            action_type = "Приемка сырья" if store_type_key == "SSP_RAW" else "Приемка товара"
            badge_variant = "emerald"
            if not active_store:
                store_type_key = "SSP_RAW"
        elif ev.event_type == PassportEventType.SPLIT_OUT.value:
            action_type = "Дробление партии"
            badge_variant = "amber"
            title = f"Партия № {p_code} • Выделено {qty_str}"
        elif ev.event_type == PassportEventType.DISPATCH.value:
            action_type = "Отправка"
            badge_variant = "red"
            title = f"Партия № {p_code} • {ev.product_name_snapshot} — {qty_str}"
        elif ev.event_type == PassportEventType.ACCEPT_RECEIPT.value:
            action_type = "Приемка"
            badge_variant = "emerald"
            title = f"Партия № {p_code} • {ev.product_name_snapshot} — {qty_str}"
        elif ev.event_type == PassportEventType.PROCESSING_CONSUME.value:
            action_type = "Передача в переработку"
            badge_variant = "purple"
        elif ev.event_type == PassportEventType.PROCESSING_PRODUCE.value:
            action_type = "Выпуск продукции"
            badge_variant = "purple"
        elif ev.event_type == PassportEventType.SHIPMENT.value:
            action_type = "Отгрузка"
            badge_variant = "slate"

        if store_type_key not in groups:
            store_type_key = "SSP_RAW"

        ev_notes = ev.notes
        if getattr(ev, "fifo_bypassed", False) and getattr(ev, "recommended_passport_code", None):
            bypass_note = f"Очередность: Отправлена в обход более ранней партии № {ev.recommended_passport_code}"
            ev_notes = f"{ev_notes} • {bypass_note}" if ev_notes else bypass_note

        details = HumanHistoryItemDetails(
            date_time=_format_dushanbe_datetime(ev.registered_at),
            store=store_display_name,
            action=action_type,
            passport_code=p_code,
            product_name=ev.product_name_snapshot,
            qty=qty_str,
            state=ev.state_snapshot,
            from_location=ev.from_location_name,
            to_location=ev.to_location_name,
            operator=ev.operator_name_snapshot,
            notes=ev_notes,
        )

        item = HumanHistoryItem(
            id=str(ev.id),
            action_type=action_type,
            badge_variant=badge_variant,
            title=title,
            store_name=store_display_name,
            store_code=store_code,
            store_type=store_type_key,
            timestamp=_format_dushanbe_time(ev.registered_at),
            created_at=ev.registered_at,
            details=details,
        )
        groups[store_type_key].append(item)

    # Map AuditLogs into SYSTEM group
    audit_translations: dict[str, tuple[str, str, str]] = {
        "USER_LOGIN": ("Вход в систему", "slate", "Вход в систему"),
        "USER_LOGOUT": ("Выход из системы", "slate", "Выход из учетной записи"),
        "PRODUCT_CREATE": ("Справочник товаров", "blue", "Создание товара"),
        "PRODUCT_UPDATE": ("Справочник товаров", "blue", "Редактирование товара"),
        "PRODUCT_DELETE": ("Справочник товаров", "blue", "Удаление товара"),
        "STORE_CREATE": ("Справочник складов", "blue", "Создание склада"),
        "STORE_UPDATE": ("Справочник складов", "blue", "Редактирование склада"),
        "STORE_DEACTIVATE": ("Справочник складов", "blue", "Деактивация склада"),
        "STORE_DELETE": ("Справочник складов", "blue", "Удаление склада"),
        "USER_CREATE": ("Сотрудники", "blue", "Добавление сотрудника"),
        "USER_UPDATE": ("Сотрудники", "blue", "Редактирование сотрудника"),
        "UNIT_CREATE": ("Справочник товаров", "blue", "Добавление единицы измерения"),
        "UNIT_UPDATE": ("Справочник товаров", "blue", "Редактирование единицы измерения"),
        "CATEGORY_CREATE": ("Справочник товаров", "blue", "Создание категории"),
        "CATEGORY_UPDATE": ("Справочник товаров", "blue", "Редактирование категории"),
        "DICTIONARY_CREATE": ("Справочник", "blue", "Создание словаря"),
        "DICTIONARY_UPDATE": ("Справочник", "blue", "Редактирование словаря"),
        "ATTRIBUTE_CREATE": ("Справочник", "blue", "Добавление атрибута"),
        "ATTRIBUTE_UPDATE": ("Справочник", "blue", "Редактирование атрибута"),
        "ATTRIBUTE_DELETE": ("Справочник", "blue", "Удаление атрибута"),
    }

    for log in audit_logs:
        if log.action in audit_translations:
            action_label, badge_variant, title = audit_translations[log.action]
        elif "PRODUCT" in log.action:
            action_label = "Справочник товаров"
            badge_variant = "blue"
            title = "Операция со справочником товаров"
        elif "STORE" in log.action:
            action_label = "Справочник складов"
            badge_variant = "blue"
            title = "Операция со справочником складов"
        elif "USER" in log.action:
            action_label = "Сотрудники"
            badge_variant = "blue"
            title = "Изменение профиля сотрудника"
        elif "UNIT" in log.action:
            action_label = "Справочник товаров"
            badge_variant = "blue"
            title = "Операция с единицей измерения"
        else:
            action_label = "Системное действие"
            badge_variant = "slate"
            title = "Действие в системе"

        details = HumanHistoryItemDetails(
            date_time=_format_dushanbe_datetime(log.created_at),
            store="Система (Входы / Справочник)",
            action=action_label,
            passport_code=None,
            product_name=None,
            qty=None,
            state=None,
            from_location=None,
            to_location=None,
            operator=user.full_name,
            notes=str(log.payload) if log.payload else None,
        )

        item = HumanHistoryItem(
            id=str(log.id),
            action_type=action_label,
            badge_variant=badge_variant,
            title=title,
            store_name="Система",
            store_code="SYS",
            store_type="SYSTEM",
            timestamp=_format_dushanbe_time(log.created_at),
            created_at=log.created_at,
            details=details,
        )
        groups["SYSTEM"].append(item)

    # Sort each group descending
    total = 0
    for k in groups:
        groups[k].sort(key=lambda x: x.created_at, reverse=True)
        total += len(groups[k])

    group_titles = {
        "SSP_RAW": "ССП (Склад сырой продукции)",
        "INTERMEDIATE_WAREHOUSE": "Склад сырья (Буферный склад)",
        "PRODUCTION": "Обвалка (Цех разделки)",
        "FGS_WAREHOUSE": "СГП (Склад готовой продукции)",
        "SYSTEM": "Система (Входы / Выходы и Справочник)",
    }

    return GroupedHistoryResponse(
        groups=groups,
        group_titles=group_titles,
        total_count=total,
    )
