from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import NotFoundError, PermissionDeniedError
from app.domain.enums import PassportEventType, PassportStatus, UserRole
from app.models.passport import Passport, PassportEvent, ProcessingAct
from app.models.product import Product
from app.models.store import Store
from app.models.user import User
from app.schemas.passport import (
    PassportEventRead,
    PassportGenealogyNode,
    PassportGenealogyTree,
    PassportRead,
    StorePassportAggregatedProduct,
    StorePassportInventorySummary,
    WaybillPassportRead,
    WaybillStoreBrief,
)
from app.services.production.common import (
    get_accessible_store_ids,
    get_passport_by_code_or_id,
    get_passport_by_id,
    serialize_act,
    serialize_event,
    serialize_passport,
)
from app.services.store_service import list_stores


async def get_stores_overview_summary(
    db: AsyncSession, *, actor: User
) -> list[dict[str, Any]]:
    """
    Единая агрегация остатков по складам для раздела «Склады»:
    Все остатки вычисляются ИСКЛЮЧИТЕЛЬНО по активным паспортам
    (status IN ('IN_STOCK', 'IN_PRODUCTION') AND current_qty > 0).
    Возвращает только склады, доступные текущему пользователю.
    """
    stores = await list_stores(db, include_inactive=False, actor=actor)
    if not stores:
        return []

    store_ids = [s.id for s in stores]

    # Загружаем все активные паспорта доступных складов
    stmt = (
        select(Passport)
        .where(
            Passport.current_store_id.in_(store_ids),
            Passport.status.in_([PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value]),
            Passport.current_qty > 0,
        )
        .options(
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.product).selectinload(Product.category),
            selectinload(Passport.current_store),
            selectinload(Passport.events),
            selectinload(Passport.processing_act),
        )
        .order_by(Passport.created_at.desc())
    )
    res = await db.execute(stmt)
    all_active_passports = list(res.scalars().all())

    # Подсчет входящих партий (IN_TRANSIT) для каждого склада
    in_transit_stmt = (
        select(Passport.pending_target_store_id, func.count(Passport.id))
        .where(
            Passport.pending_target_store_id.in_(store_ids),
            Passport.status == PassportStatus.IN_TRANSIT.value,
        )
        .group_by(Passport.pending_target_store_id)
    )
    in_transit_counts = {
        row[0]: row[1] for row in (await db.execute(in_transit_stmt)).all()
    }

    # Подсчет количества событий для каждого (store_id, product_id)
    events_stmt = (
        select(Passport.current_store_id, Passport.product_id, func.count(PassportEvent.id))
        .join(PassportEvent, PassportEvent.passport_id == Passport.id)
        .where(Passport.current_store_id.in_(store_ids))
        .group_by(Passport.current_store_id, Passport.product_id)
    )
    event_counts = {
        (row[0], row[1]): row[2] for row in (await db.execute(events_stmt)).all()
    }

    # Группировка активных паспортов по (store_id, product_id)
    passports_by_store_and_prod: dict[tuple[uuid.UUID, uuid.UUID], list[Passport]] = {}
    for p in all_active_passports:
        key = (p.current_store_id, p.product_id)
        passports_by_store_and_prod.setdefault(key, []).append(p)

    # Загружаем справочник активных товаров
    prods_res = await db.execute(
        select(Product)
        .where(Product.is_active.is_(True))
        .options(selectinload(Product.base_unit), selectinload(Product.category))
        .order_by(Product.name.asc())
    )
    products = list(prods_res.scalars().all())

    summary_list: list[dict[str, Any]] = []
    for store in stores:
        store_products: list[dict[str, Any]] = []
        total_store_stock = Decimal("0.000")
        total_store_passports = 0

        for prod in products:
            key = (store.id, prod.id)
            passports = passports_by_store_and_prod.get(key, [])
            prod_stock = sum(p.current_qty for p in passports) if passports else Decimal("0.000")

            if prod_stock > 0 or passports:
                total_store_stock += prod_stock
                total_store_passports += len(passports)

                # Группировка по состояниям (Охлажденное, Заморозка)
                by_state: dict[str, float] = {}
                for p in passports:
                    st = p.current_state or "Охлажденное"
                    by_state[st] = by_state.get(st, 0.0) + float(p.current_qty)

                last_op = passports[0].created_at.isoformat() if passports else None
                op_count = event_counts.get(key, len(passports))

                store_products.append({
                    "product_id": str(prod.id),
                    "barcode": prod.barcode,
                    "name": prod.name,
                    "sku": prod.sku,
                    "category_name": prod.category.name if prod.category else "Без категории",
                    "base_unit_name": prod.base_unit.name if prod.base_unit else "кг",
                    "current_store_stock": int(round(prod_stock)) if prod.base_unit and prod.base_unit.code == "pcs" else float(prod_stock),
                    "configured_attributes": prod.configured_attributes or [],
                    "last_operation_at": last_op,
                    "operations_count": op_count,
                    "passports_count": len(passports),
                    "by_state": by_state,
                    "passports": [serialize_passport(p).model_dump(mode="json") for p in passports],
                })

        # Сортировка: сначала крупные остатки
        store_products.sort(key=lambda x: (-x["current_store_stock"], x["name"]))

        summary_list.append({
            "id": str(store.id),
            "name": store.name,
            "code": store.code,
            "address": store.address,
            "store_type": store.store_type,
            "is_active": store.is_active,
            "products_count": len([p for p in store_products if p["current_store_stock"] > 0]),
            "total_stock": round(float(total_store_stock), 3),
            "passports_count": total_store_passports,
            "in_transit_incoming_count": in_transit_counts.get(store.id, 0),
            "products": store_products,
        })

    return summary_list


async def get_store_passport_inventory_summary(
    db: AsyncSession, store_id: uuid.UUID
) -> StorePassportInventorySummary:
    """Агрегированные остатки склада по активным паспортам (например СГП: 30 + 60 = 90 кг)."""
    store_res = await db.execute(select(Store).where(Store.id == store_id))
    store = store_res.scalar_one_or_none()
    if not store:
        raise NotFoundError("Склад не найден")

    stmt = (
        select(Passport)
        .where(
            Passport.current_store_id == store_id,
            Passport.status.in_([PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value]),
            Passport.current_qty > Decimal("0.000"),
        )
        .options(
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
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
    active_passports = list(res.scalars().all())

    in_transit_res = await db.execute(
        select(func.count(Passport.id)).where(
            Passport.pending_target_store_id == store_id,
            Passport.status == PassportStatus.IN_TRANSIT.value,
        )
    )
    in_transit_count = in_transit_res.scalar() or 0

    by_product: dict[uuid.UUID, dict[str, Any]] = {}
    total_store_stock = Decimal("0.000")

    for p in active_passports:
        total_store_stock += p.current_qty
        pid = p.product_id

        if pid not in by_product:
            unit_name = "кг"
            if p.product and p.product.base_unit:
                unit_name = p.product.base_unit.name

            by_product[pid] = {
                "product_id": pid,
                "product_name": p.product.name if p.product else "Товар",
                "barcode": p.product.barcode if p.product else "",
                "sku": p.product.sku if p.product else "",
                "unit_name": unit_name,
                "total_qty": Decimal("0.000"),
                "passports_count": 0,
                "by_state": {},
                "by_product_type": {},
                "passports": [],
            }

        group = by_product[pid]
        group["total_qty"] += p.current_qty
        group["passports_count"] += 1

        state = p.current_state or "Не указано"
        group["by_state"][state] = group["by_state"].get(state, Decimal("0.000")) + p.current_qty

        ptype = p.current_product_type or "Не указано"
        group["by_product_type"][ptype] = (
            group["by_product_type"].get(ptype, Decimal("0.000")) + p.current_qty
        )

        group["passports"].append(serialize_passport(p))

    products_list = [
        StorePassportAggregatedProduct(
            product_id=g["product_id"],
            product_name=g["product_name"],
            barcode=g["barcode"],
            sku=g["sku"],
            unit_name=g["unit_name"],
            total_qty=g["total_qty"],
            passports_count=g["passports_count"],
            by_state=g["by_state"],
            by_product_type=g["by_product_type"],
            passports=g["passports"],
        )
        for g in by_product.values()
    ]

    return StorePassportInventorySummary(
        store_id=store.id,
        store_name=store.name,
        store_code=store.code,
        store_type=store.store_type,
        total_stock=total_store_stock,
        products_count=len(products_list),
        passports_count=len(active_passports),
        in_transit_incoming_count=in_transit_count,
        products=products_list,
    )


async def get_movements_feed(
    db: AsyncSession,
    store_id: uuid.UUID | None = None,
    limit: int = 500,
    actor: User | None = None,
) -> list[dict[str, Any]]:
    """
    Единая лента движений строго из passport_events с изоляцией по доступным складам:
    Предоставляет исторические снимки остатков (balance_before_store -> balance_after_store),
    коды партий, состояние, усушку (qty_delta) и ФИО операторов.
    """
    if store_id and actor and not actor.has_store_access(store_id):
        raise PermissionDeniedError("Нет доступа к указанному складу")

    stmt = (
        select(PassportEvent)
        .options(
            selectinload(PassportEvent.passport).selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(PassportEvent.passport).selectinload(Passport.current_store),
            selectinload(PassportEvent.operator),
        )
        .order_by(PassportEvent.registered_at.desc())
        .limit(limit)
    )
    if store_id:
        stmt = stmt.where(
            or_(
                PassportEvent.to_store_id == store_id,
                PassportEvent.from_store_id == store_id,
            )
        )
    elif actor and actor.role not in (UserRole.SUPER_ADMIN.value, UserRole.DIRECTOR.value):
        accessible_ids = get_accessible_store_ids(actor)
        if not accessible_ids:
            return []
        stmt = stmt.where(
            or_(
                PassportEvent.to_store_id.in_(accessible_ids),
                PassportEvent.from_store_id.in_(accessible_ids),
            )
        )

    res = await db.execute(stmt)
    events = list(res.scalars().all())

    def _safe_float(val: Any) -> float:
        if val is None:
            return 0.0
        try:
            return float(val)
        except (ValueError, TypeError):
            return 0.0

    def _safe_iso(val: Any) -> str | None:
        if val is None:
            return None
        if hasattr(val, "isoformat"):
            return val.isoformat()
        return str(val)

    feed: list[dict[str, Any]] = []
    for ev in events:
        p = ev.passport
        passport_code = p.passport_code if p else ""
        product_name = ev.product_name_snapshot or (p.product.name if p and p.product else "Продукция")
        barcode = ev.barcode_qr_snapshot or (p.product.barcode if p and p.product else "")
        unit = p.product.base_unit.name if (p and p.product and p.product.base_unit) else "кг"

        feed.append({
            "id": str(ev.id),
            "passport_id": str(ev.passport_id),
            "passport_code": passport_code,
            "product_id": str(p.product_id) if p else None,
            "event_type": ev.event_type,
            "product_name": product_name,
            "barcode": barcode,
            "unit_name": unit,
            "state_snapshot": ev.state_snapshot,
            "state_changed_from": ev.state_changed_from,
            "product_type_snapshot": ev.product_type_snapshot,
            "qty_snapshot": _safe_float(ev.qty_snapshot),
            "qty_delta": _safe_float(ev.qty_delta),
            "batch_number": ev.batch_number_snapshot or "",
            "production_date": _safe_iso(ev.production_date_snapshot),
            "storage_responsible": ev.storage_responsible_snapshot or "",
            "registered_at": _safe_iso(ev.registered_at) or "",
            "operator_name": ev.operator_name_snapshot or (ev.operator.full_name if ev.operator else "Оператор"),
            "to_location_name": ev.to_location_name or "",
            "to_store_id": str(ev.to_store_id) if ev.to_store_id else None,
            "to_store_name": ev.to_location_name or "",
            "from_location_name": ev.from_location_name or "",
            "from_store_id": str(ev.from_store_id) if ev.from_store_id else None,
            "from_store_name": ev.from_location_name or "",
            "balance_before_store": _safe_float(ev.balance_before_store),
            "balance_after_store": _safe_float(ev.balance_after_store),
            "fifo_bypassed": bool(getattr(ev, "fifo_bypassed", False)),
            "recommended_passport_code": getattr(ev, "recommended_passport_code", None),
            "notes": ev.notes,
            "custom_attributes": ev.custom_attributes or {},
        })

    return feed


def _code_sort_key(code: str) -> tuple:
    return tuple(
        (0, int(part)) if part.isdigit() else (1, part)
        for part in (code or "").replace("-", ".").split(".")
    )


async def get_genealogy_tree(
    db: AsyncSession, passport_id: uuid.UUID | str
) -> PassportGenealogyTree:
    """Двунаправленная прослеживаемость + интерактивное дерево всей партии от корня."""
    current_passport = await get_passport_by_code_or_id(db, str(passport_id))

    # 1. Находим корень партии (Root Passport)
    root_id = current_passport.root_passport_id
    if not root_id:
        curr = current_passport
        seen = {curr.id}
        while curr.parent_passport_id:
            if curr.parent_passport_id in seen:
                break
            seen.add(curr.parent_passport_id)
            parent = await get_passport_by_id(db, curr.parent_passport_id)
            curr = parent
        root_passport = curr
    else:
        root_passport = await get_passport_by_id(db, root_id)

    # 2. Загружаем все паспорта этой партии (по root_passport_id или parent_passport_id)
    all_family_stmt = (
        select(Passport)
        .where(
            or_(
                Passport.id == root_passport.id,
                Passport.root_passport_id == root_passport.id,
                Passport.parent_passport_id == root_passport.id,
            )
        )
        .options(
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
            selectinload(Passport.events),
            selectinload(Passport.processing_act).selectinload(ProcessingAct.store),
            selectinload(Passport.processing_act).selectinload(ProcessingAct.target_store),
            selectinload(Passport.processing_act).selectinload(ProcessingAct.performed_by),
            selectinload(Passport.processing_act)
            .selectinload(ProcessingAct.source_passport)
            .selectinload(Passport.product),
        )
        .order_by(Passport.created_at.asc())
    )
    all_family_res = await db.execute(all_family_stmt)
    all_passports = list(all_family_res.scalars().all())

    family_ids = {p.id for p in all_passports}
    act_ids_from_passports = {p.processing_act_id for p in all_passports if p.processing_act_id}
    acts_conds = [ProcessingAct.source_passport_id.in_(family_ids)]
    if act_ids_from_passports:
        acts_conds.append(ProcessingAct.id.in_(act_ids_from_passports))

    all_acts_stmt = (
        select(ProcessingAct)
        .where(or_(*acts_conds))
        .options(
            selectinload(ProcessingAct.store),
            selectinload(ProcessingAct.target_store),
            selectinload(ProcessingAct.performed_by),
            selectinload(ProcessingAct.source_passport).selectinload(Passport.product),
        )
        .order_by(ProcessingAct.performed_at.asc(), ProcessingAct.created_at.asc())
    )
    all_acts = list((await db.execute(all_acts_stmt)).scalars().all())
    acts_read = [serialize_act(a) for a in all_acts]

    # Map children by parent_id
    children_by_parent: dict[uuid.UUID, list[Passport]] = {}
    passport_by_id_map: dict[uuid.UUID, Passport] = {}
    for p in all_passports:
        passport_by_id_map[p.id] = p
        if p.parent_passport_id:
            children_by_parent.setdefault(p.parent_passport_id, []).append(p)

    def _build_node(p: Passport) -> PassportGenealogyNode:
        kids = children_by_parent.get(p.id, [])
        kids_sorted = sorted(kids, key=lambda x: _code_sort_key(x.passport_code))
        child_nodes = [_build_node(k) for k in kids_sorted]

        act_read = serialize_act(p.processing_act) if p.processing_act else None
        unit = p.product.base_unit.name if (p.product and p.product.base_unit) else "кг"

        return PassportGenealogyNode(
            id=p.id,
            passport_code=p.passport_code,
            lineage_path=p.lineage_path or p.passport_code,
            qr_payload=p.qr_payload,
            product_name=p.product.name if p.product else "Товар",
            unit_name=unit,
            initial_qty=p.initial_qty or p.current_qty,
            current_qty=p.current_qty,
            current_state=p.current_state,
            current_product_type=p.current_product_type,
            current_store_name=p.current_store.name if p.current_store else "",
            current_store_type=p.current_store.store_type if p.current_store else "OTHER",
            status=p.status,
            processing_act=act_read,
            children=child_nodes,
        )

    tree_root = _build_node(root_passport)

    # Linear ancestors
    ancestors: list[PassportRead] = []
    curr = current_passport
    seen_anc = {curr.id}
    while curr.parent_passport_id:
        if curr.parent_passport_id in seen_anc:
            break
        seen_anc.add(curr.parent_passport_id)
        parent = passport_by_id_map.get(curr.parent_passport_id)
        if not parent:
            parent = await get_passport_by_id(db, curr.parent_passport_id)
        ancestors.append(serialize_passport(parent))
        curr = parent

    # Linear descendants
    descendants: list[PassportRead] = []
    queue = [current_passport.id]
    visited_desc = set(queue)
    while queue:
        pid = queue.pop(0)
        kids = sorted(children_by_parent.get(pid, []), key=lambda x: _code_sort_key(x.passport_code))
        for k in kids:
            if k.id not in visited_desc:
                visited_desc.add(k.id)
                queue.append(k.id)
                descendants.append(serialize_passport(k))

    act_read = (
        serialize_act(current_passport.processing_act)
        if current_passport.processing_act
        else None
    )

    return PassportGenealogyTree(
        current=serialize_passport(current_passport),
        processing_act=act_read,
        acts=acts_read,
        tree_root=tree_root,
        ancestors=ancestors,
        descendants=descendants,
    )


async def list_all_passport_events(
    db: AsyncSession,
    store_id: uuid.UUID | None = None,
    limit: int = 250,
    actor: User | None = None,
) -> list[PassportEventRead]:
    """Список всех событий движения партий (хронология) с изоляцией складов."""
    if store_id and actor and not actor.has_store_access(store_id):
        raise PermissionDeniedError("Нет доступа к указанному складу")

    stmt = (
        select(PassportEvent)
        .order_by(PassportEvent.registered_at.desc())
        .limit(limit)
    )
    if store_id:
        stmt = stmt.where(
            or_(
                PassportEvent.to_store_id == store_id,
                PassportEvent.from_store_id == store_id,
            )
        )
    elif actor and actor.role not in (UserRole.SUPER_ADMIN.value, UserRole.DIRECTOR.value):
        accessible_ids = get_accessible_store_ids(actor)
        if not accessible_ids:
            return []
        stmt = stmt.where(
            or_(
                PassportEvent.to_store_id.in_(accessible_ids),
                PassportEvent.from_store_id.in_(accessible_ids),
            )
        )
    res = await db.execute(stmt)
    events = res.scalars().all()
    return [serialize_event(ev) for ev in events]


async def get_waybill_passport(
    db: AsyncSession, *, actor: User, batch_number: str
) -> WaybillPassportRead:
    """Формирует агрегированный паспорт накладной (все партии, остатки, склады и история) с учетом изоляции складов."""
    clean = batch_number.strip()
    upper = clean.upper()
    if upper.startswith("DOC:"):
        clean = clean[4:].strip()
    elif upper.startswith("WB:"):
        clean = clean[3:].strip()

    if not clean:
        raise NotFoundError("Накладная не указана")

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
            selectinload(Passport.parent_passport),
            selectinload(Passport.product).selectinload(Product.base_unit),
            selectinload(Passport.current_store),
            selectinload(Passport.pending_target_store),
            selectinload(Passport.events),
            selectinload(Passport.processing_act).selectinload(ProcessingAct.store),
            selectinload(Passport.processing_act).selectinload(ProcessingAct.target_store),
            selectinload(Passport.processing_act).selectinload(ProcessingAct.performed_by),
            selectinload(Passport.dispatch_group),
        )
        .order_by(Passport.created_at.desc())
    )
    all_matches = list((await db.execute(stmt)).scalars().all())
    visible_passports = [
        p
        for p in all_matches
        if actor.has_store_access(p.current_store_id)
        or (p.pending_target_store_id and actor.has_store_access(p.pending_target_store_id))
    ]
    if not visible_passports:
        raise NotFoundError(f"Накладная «{clean}» не найдена")

    canonical_batch = visible_passports[0].batch_number
    status_priority = {
        PassportStatus.IN_STOCK.value: 0,
        PassportStatus.IN_PRODUCTION.value: 1,
        PassportStatus.IN_TRANSIT.value: 2,
    }
    visible_passports.sort(
        key=lambda p: (
            status_priority.get(p.status, 3),
            p.passport_code,
        )
    )

    totals_by_unit: dict[str, Decimal] = {}
    stores_map: dict[uuid.UUID, WaybillStoreBrief] = {}
    suppliers: list[str] = []
    seen_suppliers: set[str] = set()
    states: list[str] = []
    seen_states: set[str] = set()
    responsibles: list[str] = []
    seen_responsibles: set[str] = set()
    prod_dates: set[date] = set()

    active_count = 0
    in_transit_count = 0
    all_events_map: dict[uuid.UUID, PassportEvent] = {}

    for p in visible_passports:
        is_active = (
            p.status in (PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value)
            and p.current_qty > Decimal("0.000")
        )
        if is_active:
            active_count += 1
            unit = p.product.base_unit.name if (p.product and p.product.base_unit) else "кг"
            totals_by_unit[unit] = totals_by_unit.get(unit, Decimal("0.000")) + p.current_qty
            if p.current_state and p.current_state not in seen_states:
                seen_states.add(p.current_state)
                states.append(p.current_state)
        elif p.status == PassportStatus.IN_TRANSIT.value:
            in_transit_count += 1

        if p.current_store:
            if p.current_store.id not in stores_map:
                stores_map[p.current_store.id] = WaybillStoreBrief(
                    store_id=p.current_store.id,
                    store_name=p.current_store.name,
                    store_type=p.current_store.store_type,
                    active_count=0,
                )
            if is_active:
                stores_map[p.current_store.id].active_count += 1

        if p.current_storage_responsible and p.current_storage_responsible not in seen_responsibles:
            seen_responsibles.add(p.current_storage_responsible)
            responsibles.append(p.current_storage_responsible)

        if p.production_date:
            prod_dates.add(p.production_date)

        for ev in p.events or []:
            all_events_map[ev.id] = ev
            if (
                ev.event_type == PassportEventType.INITIAL_RECEIPT.value
                and ev.from_location_name
                and ev.from_location_name not in seen_suppliers
            ):
                seen_suppliers.add(ev.from_location_name)
                suppliers.append(ev.from_location_name)

    sorted_events = sorted(
        all_events_map.values(),
        key=lambda ev: ev.registered_at,
        reverse=True,
    )

    return WaybillPassportRead(
        batch_number=canonical_batch,
        qr_payload=f"DOC:{canonical_batch}",
        total_passports=len(visible_passports),
        active_passports=active_count,
        in_transit_passports=in_transit_count,
        totals_by_unit=totals_by_unit,
        stores=list(stores_map.values()),
        suppliers=suppliers,
        states=states,
        responsibles=responsibles,
        production_dates=sorted(prod_dates),
        passports=[serialize_passport(p) for p in visible_passports],
        events=[serialize_event(ev) for ev in sorted_events],
    )
