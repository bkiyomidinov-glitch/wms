from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import hash_password
from app.domain.enums import PassportEventType, PassportStatus, StoreType, UserRole
from app.models.audit_log import AuditLog
from app.models.dictionary import CustomDictionary
from app.models.passport import Passport, PassportEvent, ProcessingAct, ProcessingActInput
from app.models.product import Product, ProductAllowedUnit
from app.models.store import Store
from app.models.supplier import Supplier
from app.models.unit import UnitOfMeasure
from app.models.user import User, UserStore


STANDARD_UNITS = [
    {"code": "kg", "name": "кг", "plural_name": "килограммов"},
    {"code": "pcs", "name": "шт", "plural_name": "штук"},
    {"code": "g", "name": "г", "plural_name": "граммов"},
    {"code": "l", "name": "л", "plural_name": "литров"},
    {"code": "box", "name": "коробка", "plural_name": "коробок"},
]

STANDARD_SUPPLIERS = [
    {
        "code": "SUP-01",
        "name": "Фермерское хозяйство «Бахор»",
        "contact_person": "Шарипов Д.",
        "phone": "+992 90 000 11 01",
        "address": "РРП, район Рудаки",
    },
    {
        "code": "SUP-02",
        "name": "Птицефабрика «Сафо»",
        "contact_person": "Мирзоев К.",
        "phone": "+992 90 000 11 02",
        "address": "Согдийская обл., г. Худжанд",
    },
    {
        "code": "SUP-03",
        "name": "Основной поставщик",
        "contact_person": "Отдел закупок",
        "phone": None,
        "address": "г. Душанбе",
    },
]


async def ensure_standard_suppliers(db: AsyncSession) -> None:
    for item in STANDARD_SUPPLIERS:
        res = await db.execute(
            select(Supplier).where(
                (Supplier.code == item["code"]) | (Supplier.name == item["name"])
            )
        )
        if not res.scalar_one_or_none():
            db.add(
                Supplier(
                    name=item["name"],
                    code=item["code"],
                    contact_person=item["contact_person"],
                    phone=item["phone"],
                    address=item["address"],
                    is_active=True,
                )
            )
    await db.flush()


async def ensure_standard_units(db: AsyncSession) -> dict[str, UnitOfMeasure]:
    unit_map: dict[str, UnitOfMeasure] = {}
    for item in STANDARD_UNITS:
        res = await db.execute(select(UnitOfMeasure).where(UnitOfMeasure.code == item["code"]))
        unit = res.scalar_one_or_none()
        if not unit:
            unit = UnitOfMeasure(
                code=item["code"],
                name=item["name"],
                plural_name=item["plural_name"],
                is_active=True,
            )
            db.add(unit)
            await db.flush()
        unit_map[item["code"]] = unit
    return unit_map


async def ensure_custom_dictionaries(db: AsyncSession) -> None:
    res = await db.execute(select(CustomDictionary).where(CustomDictionary.slug == "passport_states"))
    if not res.scalar_one_or_none():
        db.add(
            CustomDictionary(
                name="Состояние продукции",
                slug="passport_states",
                items=[
                    {"value": "Охлажденное", "label": "Охлажденное", "color": "#0284C7"},
                    {"value": "Заморозка", "label": "Заморозка", "color": "#2563EB"},
                    {"value": "Глубокая заморозка", "label": "Глубокая заморозка", "color": "#1D4ED8"},
                    {"value": "Парное", "label": "Парное", "color": "#059669"},
                ],
                is_active=True,
            )
        )

    res = await db.execute(select(CustomDictionary).where(CustomDictionary.slug == "product_types"))
    if not res.scalar_one_or_none():
        db.add(
            CustomDictionary(
                name="Вид продукции",
                slug="product_types",
                items=[
                    {"value": "Сырье пром.", "label": "Сырье промышленное"},
                    {"value": "Субпродукты", "label": "Субпродукты"},
                    {"value": "Г.П.", "label": "Готовая продукция"},
                ],
                is_active=True,
            )
        )
    await db.flush()


async def seed_clean_production_data(db: AsyncSession, reset_all: bool = False) -> None:
    """
    Создание чистых начальных данных Pokiza:
    - 4 реальных производственных склада (ССП, Склад сырья, Обвалка, СГП)
    - 5 реальных товаров (Тушка, Филе, Голень, Крыло, Вода Хаёт 0.5 литров)
    - Персонал с разграничением доступа (admin, director, manager, операторы по складам)
    - 4 сквозные реалистичные цепочки движения партий с точной фиксацией истории и приоритетов (FIFO)
    """
    units = await ensure_standard_units(db)
    await ensure_custom_dictionaries(db)
    await ensure_standard_suppliers(db)
    unit_kg = units["kg"]
    unit_pcs = units["pcs"]

    if reset_all:
        # 1. Clear old transactions
        await db.execute(text("DELETE FROM inventory_transactions"))

        # 2. Reset passports & events
        await db.execute(text("UPDATE passports SET processing_act_id = NULL, parent_passport_id = NULL, root_passport_id = NULL, dispatch_group_id = NULL"))
        await db.execute(text("UPDATE passport_events SET dispatch_group_id = NULL"))
        await db.execute(delete(ProcessingActInput))
        await db.execute(delete(PassportEvent))
        await db.execute(delete(ProcessingAct))
        await db.execute(delete(Passport))
        await db.execute(text("DELETE FROM dispatch_groups"))
        await db.flush()

        # 3. Clean up non-standard stores
        await db.execute(text("DELETE FROM user_stores WHERE store_id IN (SELECT id FROM stores WHERE code IS NULL OR code NOT IN ('SSP-01', 'RAW-01', 'PROD-01', 'FGS-01'))"))
        await db.execute(text("UPDATE users SET store_id = NULL WHERE store_id IN (SELECT id FROM stores WHERE code IS NULL OR code NOT IN ('SSP-01', 'RAW-01', 'PROD-01', 'FGS-01'))"))
        await db.execute(text("DELETE FROM stores WHERE code IS NULL OR code NOT IN ('SSP-01', 'RAW-01', 'PROD-01', 'FGS-01')"))
        await db.flush()

        # 4. Clean up non-standard products & stale categories
        await db.execute(text("UPDATE products SET category_id = NULL WHERE barcode IN ('4870001001', '4870001002', '4870001003', '4870001004', '4870001005')"))
        await db.execute(text("DELETE FROM categories WHERE slug IN ('sausages', 'wieners', 'delicacies', 'semi-finished', 'meat-poultry', 'dairy', 'cheeses', 'beverages', 'groceries', 'confectionery')"))
        await db.execute(text("DELETE FROM product_allowed_units WHERE product_id IN (SELECT id FROM products WHERE barcode NOT IN ('4870001001', '4870001002', '4870001003', '4870001004', '4870001005'))"))
        await db.execute(text("DELETE FROM products WHERE barcode NOT IN ('4870001001', '4870001002', '4870001003', '4870001004', '4870001005')"))
        await db.flush()

    # Четыре производственных склада
    store_configs = [
        {
            "name": "ССП (Склад сырой продукции)",
            "code": "SSP-01",
            "store_type": StoreType.SSP_RAW.value,
            "address": "г. Душанбе, Терминал сырья (ССП)",
        },
        {
            "name": "Склад сырья",
            "code": "RAW-01",
            "store_type": StoreType.INTERMEDIATE_WAREHOUSE.value,
            "address": "г. Душанбе, Промзона 14 (Буферный склад)",
        },
        {
            "name": "Обвалка",
            "code": "PROD-01",
            "store_type": StoreType.PRODUCTION.value,
            "address": "г. Душанбе, Цех разделки и обвалки",
        },
        {
            "name": "СГП",
            "code": "FGS-01",
            "store_type": StoreType.FGS_WAREHOUSE.value,
            "address": "г. Душанбе, Склад готовой продукции",
        },
    ]

    stores: dict[str, Store] = {}
    for cfg in store_configs:
        res = await db.execute(select(Store).where(Store.code == cfg["code"]))
        st = res.scalar_one_or_none()
        if not st:
            res_by_name = await db.execute(select(Store).where(Store.name == cfg["name"]))
            st = res_by_name.scalar_one_or_none()

        if not st:
            st = Store(
                name=cfg["name"],
                code=cfg["code"],
                store_type=cfg["store_type"],
                address=cfg["address"],
                is_active=True,
            )
            db.add(st)
            await db.flush()
        else:
            st.name = cfg["name"]
            st.store_type = cfg["store_type"]
            st.code = cfg["code"]
            st.address = cfg["address"]
            st.is_active = True
            await db.flush()
        stores[cfg["code"]] = st

    ssp_store = stores["SSP-01"]
    raw_store = stores["RAW-01"]
    prod_store = stores["PROD-01"]
    fgs_store = stores["FGS-01"]
    all_store_ids = [ssp_store.id, raw_store.id, prod_store.id, fgs_store.id]

    # Корпоративные пользователи
    full_permissions = {
        "can_inbound": True,
        "can_outbound": True,
        "can_process": True,
        "can_view_stock": True,
        "can_view_movements": True,
        "can_manage_products": True,
        "can_manage_stores": True,
        "can_manage_users": True,
    }

    user_configs = [
        {
            "username": "admin",
            "full_name": "Тимур Рахимов",
            "password": "Admin123!",
            "role": UserRole.SUPER_ADMIN.value,
            "shift_name": "Руководство",
            "primary_store": ssp_store.id,
            "stores": all_store_ids,
            "permissions": full_permissions,
        },
        {
            "username": "director",
            "full_name": "Рустам Каримов",
            "password": "Director123!",
            "role": UserRole.DIRECTOR.value,
            "shift_name": "Дирекция",
            "primary_store": ssp_store.id,
            "stores": all_store_ids,
            "permissions": full_permissions,
        },
        {
            "username": "manager",
            "full_name": "Зарина Холова",
            "password": "Manager123!",
            "role": UserRole.MANAGER.value,
            "shift_name": "Логистика",
            "primary_store": raw_store.id,
            "stores": all_store_ids,
            "permissions": full_permissions,
        },
        {
            "username": "operator_ssp",
            "full_name": "Алишер Саидов (ССП)",
            "password": "Operator123!",
            "role": UserRole.OPERATOR.value,
            "shift_name": "Смена ССП",
            "primary_store": ssp_store.id,
            "stores": [ssp_store.id],
            "permissions": {
                "can_inbound": True,
                "can_outbound": True,
                "can_process": False,
                "can_view_stock": True,
                "can_view_movements": True,
                "can_manage_products": False,
                "can_manage_stores": False,
                "can_manage_users": False,
            },
        },
        {
            "username": "operator_raw",
            "full_name": "Баходир Назаров (Склад)",
            "password": "Operator123!",
            "role": UserRole.OPERATOR.value,
            "shift_name": "Смена Буфер",
            "primary_store": raw_store.id,
            "stores": [raw_store.id],
            "permissions": {
                "can_inbound": True,
                "can_outbound": True,
                "can_process": False,
                "can_view_stock": True,
                "can_view_movements": True,
                "can_manage_products": False,
                "can_manage_stores": False,
                "can_manage_users": False,
            },
        },
        {
            "username": "operator_prod",
            "full_name": "Дилшод Раджабов (Обвалка)",
            "password": "Operator123!",
            "role": UserRole.OPERATOR.value,
            "shift_name": "Смена Цех",
            "primary_store": prod_store.id,
            "stores": [prod_store.id],
            "permissions": {
                "can_inbound": True,
                "can_outbound": True,
                "can_process": True,
                "can_view_stock": True,
                "can_view_movements": True,
                "can_manage_products": False,
                "can_manage_stores": False,
                "can_manage_users": False,
            },
        },
        {
            "username": "operator_fgs",
            "full_name": "Фарход Каримов (СГП)",
            "password": "Operator123!",
            "role": UserRole.OPERATOR.value,
            "shift_name": "Смена СГП",
            "primary_store": fgs_store.id,
            "stores": [fgs_store.id],
            "permissions": {
                "can_inbound": True,
                "can_outbound": True,
                "can_process": False,
                "can_view_stock": True,
                "can_view_movements": True,
                "can_manage_products": False,
                "can_manage_stores": False,
                "can_manage_users": False,
            },
        },
        {
            "username": "operator",
            "full_name": "Алишер Саидов",
            "password": "Operator123!",
            "role": UserRole.OPERATOR.value,
            "shift_name": "Смена А",
            "primary_store": ssp_store.id,
            "stores": [ssp_store.id, raw_store.id],
            "permissions": {
                "can_inbound": True,
                "can_outbound": True,
                "can_process": True,
                "can_view_stock": True,
                "can_view_movements": True,
                "can_manage_products": False,
                "can_manage_stores": False,
                "can_manage_users": False,
            },
        },
    ]

    for ucfg in user_configs:
        res = await db.execute(select(User).where(User.username == ucfg["username"]))
        u = res.scalar_one_or_none()
        if not u:
            u = User(
                username=ucfg["username"],
                full_name=ucfg["full_name"],
                password_hash=hash_password(ucfg["password"]),
                role=ucfg["role"],
                shift_name=ucfg["shift_name"],
                store_id=ucfg["primary_store"],
                permissions=ucfg["permissions"],
                is_active=True,
            )
            db.add(u)
            await db.flush()
        else:
            u.full_name = ucfg["full_name"]
            u.role = ucfg["role"]
            u.password_hash = hash_password(ucfg["password"])
            u.store_id = ucfg["primary_store"]
            u.permissions = ucfg["permissions"]
            u.is_active = True
            await db.flush()

        await db.execute(delete(UserStore).where(UserStore.user_id == u.id))
        for sid in ucfg["stores"]:
            db.add(UserStore(user_id=u.id, store_id=sid))
        await db.flush()

    # 5 Реальных товаров
    product_specs = [
        {"name": "Тушка", "barcode": "4870001001", "sku": "RAW-TUSHKA-01", "unit": unit_kg},
        {"name": "Филе", "barcode": "4870001002", "sku": "FGS-FILE-01", "unit": unit_kg},
        {"name": "Голень", "barcode": "4870001003", "sku": "FGS-GOLEN-01", "unit": unit_kg},
        {"name": "Крыло", "barcode": "4870001004", "sku": "FGS-KRYLO-01", "unit": unit_kg},
        {"name": "Вода Хаёт 0.5 литров", "barcode": "4870001005", "sku": "BEV-WATER-05", "unit": unit_pcs},
    ]

    products: dict[str, Product] = {}
    for spec in product_specs:
        res = await db.execute(select(Product).where(Product.barcode == spec["barcode"]))
        p = res.scalar_one_or_none()
        if not p:
            p = Product(
                name=spec["name"],
                barcode=spec["barcode"],
                sku=spec["sku"],
                category_id=None,
                base_unit_id=spec["unit"].id,
                current_stock_base=Decimal("0.0000"),
                allow_negative_stock=False,
                is_active=True,
            )
            db.add(p)
            await db.flush()
            db.add(
                ProductAllowedUnit(
                    product_id=p.id,
                    unit_id=spec["unit"].id,
                    multiplier_to_base=Decimal("1.0000"),
                )
            )
            await db.flush()
        else:
            p.name = spec["name"]
            p.sku = spec["sku"]
            p.category_id = None
            p.base_unit_id = spec["unit"].id
            p.is_active = True
            await db.flush()
        products[spec["name"]] = p

    prod_tushka = products["Тушка"]
    prod_file = products["Филе"]
    prod_golen = products["Голень"]
    prod_krylo = products["Крыло"]
    prod_water = products["Вода Хаёт 0.5 литров"]

    admin_res = await db.execute(select(User).where(User.username == "admin"))
    admin = admin_res.scalar_one()

    now_utc = datetime.now(timezone.utc)
    today = date(2026, 11, 24)

    # -------------------------------------------------------------------------
    # 0. НАЧАЛЬНЫЕ БАЗОВЫЕ ПАРТИИ НА СГП (по 30 кг Филе, Голень, Крыло)
    # -------------------------------------------------------------------------
    sgp_items = [
        {"prod": prod_file, "code": "SGP-F-01", "qr": "PKZ:SGP-F-01", "name": "Филе"},
        {"prod": prod_golen, "code": "SGP-G-01", "qr": "PKZ:SGP-G-01", "name": "Голень"},
        {"prod": prod_krylo, "code": "SGP-K-01", "qr": "PKZ:SGP-K-01", "name": "Крыло"},
    ]

    for item in sgp_items:
        existing_p = (await db.execute(select(Passport).where(Passport.passport_code == item["code"]))).scalar_one_or_none()
        if not existing_p:
            p_id = uuid.uuid4()
            p_obj = Passport(
                id=p_id,
                passport_code=item["code"],
                lineage_path=item["code"],
                qr_payload=item["qr"],
                root_passport_id=p_id,
                parent_passport_id=None,
                processing_act_id=None,
                child_seq=0,
                product_id=item["prod"].id,
                batch_number="ПАРТИЯ-СГП-001",
                production_date=today - timedelta(days=2),
                current_state="Охлажденное",
                current_product_type="Г.П.",
                initial_qty=Decimal("30.000"),
                current_qty=Decimal("30.000"),
                current_store_id=fgs_store.id,
                pending_target_store_id=None,
                current_storage_responsible="Каримов Ф.Х.",
                status=PassportStatus.IN_STOCK.value,
                custom_attributes={},
                created_by_operator_id=admin.id,
                arrived_at_store_at=now_utc - timedelta(days=2),
                created_at=now_utc - timedelta(days=2),
                updated_at=now_utc - timedelta(days=2),
            )
            db.add(p_obj)
            await db.flush()

            db.add(
                PassportEvent(
                    passport_id=p_obj.id,
                    event_type=PassportEventType.INITIAL_RECEIPT.value,
                    state_snapshot="Охлажденное",
                    product_type_snapshot="Г.П.",
                    product_name_snapshot=item["name"],
                    barcode_qr_snapshot=f"{item['prod'].barcode} / {item['qr']}",
                    qty_snapshot=Decimal("30.000"),
                    qty_delta=Decimal("0.000"),
                    batch_number_snapshot="ПАРТИЯ-СГП-001",
                    production_date_snapshot=today - timedelta(days=2),
                    storage_responsible_snapshot="Каримов Ф.Х.",
                    registered_at=now_utc - timedelta(days=2),
                    operator_id=admin.id,
                    operator_name_snapshot=admin.full_name,
                    to_location_name=fgs_store.name,
                    to_store_id=fgs_store.id,
                    from_location_name="Начальный остаток склада",
                    from_store_id=None,
                    balance_before_store=Decimal("0.000"),
                    balance_after_store=Decimal("30.000"),
                    state_changed_from=None,
                    fifo_bypassed=False,
                    recommended_passport_code=None,
                    notes="Стартовый баланс ячейки СГП",
                    custom_attributes={},
                )
            )

    # -------------------------------------------------------------------------
    # ЦЕПОЧКА 1: Полный 4-этапный цикл (ССП -> Склад -> Обвалка -> СГП)
    # Корневая партия № 1 (700 кг Тушка на ССП)
    # -------------------------------------------------------------------------
    p1 = (await db.execute(select(Passport).where(Passport.passport_code == "1"))).scalar_one_or_none()
    if not p1:
        p1_id = uuid.uuid4()
        # Исходно 700 кг. Отправлено: 200 кг (в 1.1) и 300 кг (в 1.2). Остаток на ССП: 200 кг.
        p1 = Passport(
            id=p1_id,
            passport_code="1",
            lineage_path="1",
            qr_payload="PKZ:1",
            root_passport_id=p1_id,
            parent_passport_id=None,
            processing_act_id=None,
            child_seq=2,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-001",
            production_date=today,
            current_state="Охлажденное",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("700.000"),
            current_qty=Decimal("200.000"),
            current_store_id=ssp_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Иванов А.И.",
            status=PassportStatus.IN_STOCK.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(hours=14),
            created_at=now_utc - timedelta(hours=14),
            updated_at=now_utc - timedelta(hours=8),
        )
        db.add(p1)
        await db.flush()

        # Событие 1: Первичная приемка 700 кг
        db.add(
            PassportEvent(
                passport_id=p1.id,
                event_type=PassportEventType.INITIAL_RECEIPT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:1",
                qty_snapshot=Decimal("700.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-001",
                production_date_snapshot=today,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(hours=14),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                to_location_name=ssp_store.name,
                to_store_id=ssp_store.id,
                from_location_name="Птицефабрика №1 (Поставщик)",
                from_store_id=None,
                balance_before_store=Decimal("0.000"),
                balance_after_store=Decimal("700.000"),
                state_changed_from=None,
                fifo_bypassed=False,
                recommended_passport_code=None,
                notes="Первичная приемка крупной корневой партии сырья на ССП (накладная № 104)",
                custom_attributes={},
            )
        )

        # Событие 2: Выделение 200 кг в адрес Склада сырья -> рождение 1.1
        db.add(
            PassportEvent(
                passport_id=p1.id,
                event_type=PassportEventType.SPLIT_OUT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:1",
                qty_snapshot=Decimal("200.000"),
                qty_delta=Decimal("-200.000"),
                batch_number_snapshot="ПАРТИЯ-2026-001",
                production_date_snapshot=today,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(hours=12),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("700.000"),
                balance_after_store=Decimal("500.000"),
                state_changed_from=None,
                fifo_bypassed=False,
                recommended_passport_code=None,
                notes="Частичное дробление: выдача 200 кг в адрес Склада сырья (создана партия 1.1)",
                custom_attributes={},
            )
        )

        # Партия 1.1: 200 кг передана на Склад сырья, оттуда в Обвалку и полностью переработана (PROCESSED)
        p1_1_id = uuid.uuid4()
        p1_1 = Passport(
            id=p1_1_id,
            passport_code="1.1",
            lineage_path="1.1",
            qr_payload="PKZ:1.1",
            root_passport_id=p1_id,
            parent_passport_id=p1_id,
            processing_act_id=None,
            child_seq=3,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-001",
            production_date=today,
            current_state="Охлажденное",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("200.000"),
            current_qty=Decimal("0.000"),
            current_store_id=prod_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Раджабов Д.",
            status=PassportStatus.PROCESSED.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(hours=9),
            created_at=now_utc - timedelta(hours=12),
            updated_at=now_utc - timedelta(hours=6),
        )
        db.add(p1_1)
        await db.flush()

        # События 1.1:
        # a) Отправка с ССП
        db.add(
            PassportEvent(
                passport_id=p1_1.id,
                event_type=PassportEventType.DISPATCH.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:1.1",
                qty_snapshot=Decimal("200.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-001",
                production_date_snapshot=today,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(hours=12),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("0.000"),
                balance_after_store=Decimal("0.000"),
                notes="Отправка с ССП на Склад сырья",
                custom_attributes={},
            )
        )
        # b) Приемка на Складе сырья
        db.add(
            PassportEvent(
                passport_id=p1_1.id,
                event_type=PassportEventType.ACCEPT_RECEIPT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:1.1",
                qty_snapshot=Decimal("200.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-001",
                production_date_snapshot=today,
                storage_responsible_snapshot="Назаров Б.",
                registered_at=now_utc - timedelta(hours=11),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("0.000"),
                balance_after_store=Decimal("200.000"),
                notes="Принято на Складе сырья",
                custom_attributes={},
            )
        )
        # c) Передача со Склада сырья в Обвалку
        db.add(
            PassportEvent(
                passport_id=p1_1.id,
                event_type=PassportEventType.DISPATCH.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:1.1",
                qty_snapshot=Decimal("200.000"),
                qty_delta=Decimal("-200.000"),
                batch_number_snapshot="ПАРТИЯ-2026-001",
                production_date_snapshot=today,
                storage_responsible_snapshot="Назаров Б.",
                registered_at=now_utc - timedelta(hours=10),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=raw_store.name,
                from_store_id=raw_store.id,
                to_location_name=prod_store.name,
                to_store_id=prod_store.id,
                balance_before_store=Decimal("200.000"),
                balance_after_store=Decimal("0.000"),
                notes="Передача партионной тушки в Цех обвалки",
                custom_attributes={},
            )
        )
        # d) Приемка в Цехе обвалки
        db.add(
            PassportEvent(
                passport_id=p1_1.id,
                event_type=PassportEventType.ACCEPT_RECEIPT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:1.1",
                qty_snapshot=Decimal("200.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-001",
                production_date_snapshot=today,
                storage_responsible_snapshot="Раджабов Д.",
                registered_at=now_utc - timedelta(hours=9),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=raw_store.name,
                from_store_id=raw_store.id,
                to_location_name=prod_store.name,
                to_store_id=prod_store.id,
                balance_before_store=Decimal("0.000"),
                balance_after_store=Decimal("200.000"),
                notes="Принято в цехе обвалки в работу",
                custom_attributes={},
            )
        )

        # e) Акт переработки партии 1.1
        act1 = ProcessingAct(
            id=uuid.uuid4(),
            act_code="АКТ-ОБВ-001",
            source_passport_id=p1_1.id,
            store_id=prod_store.id,
            target_store_id=fgs_store.id,
            performed_by_id=admin.id,
            performed_at=now_utc - timedelta(hours=7),
            input_qty=Decimal("200.000"),
            output_qty=Decimal("180.000"),
            loss_qty=Decimal("20.000"),
            loss_percent=Decimal("10.00"),
            loss_reason="кости и обрезь",
            notes="Переработка партии № 1.1: Филе 60 кг, Голень 60 кг, Крыло 60 кг, потери 20 кг (10%, кости и обрезь)",
        )
        db.add(act1)
        await db.flush()
        db.add(
            ProcessingActInput(
                processing_act_id=act1.id,
                passport_id=p1_1.id,
                input_qty=Decimal("200.000"),
            )
        )
        p1_1.processing_act_id = act1.id
        await db.flush()

        # Списание 1.1 на обвалку
        db.add(
            PassportEvent(
                passport_id=p1_1.id,
                event_type=PassportEventType.PROCESSING_CONSUME.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:1.1",
                qty_snapshot=Decimal("200.000"),
                qty_delta=Decimal("-200.000"),
                batch_number_snapshot="ПАРТИЯ-2026-001",
                production_date_snapshot=today,
                storage_responsible_snapshot="Раджабов Д.",
                registered_at=now_utc - timedelta(hours=7),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=prod_store.name,
                from_store_id=prod_store.id,
                to_location_name=fgs_store.name,
                to_store_id=fgs_store.id,
                balance_before_store=Decimal("200.000"),
                balance_after_store=Decimal("0.000"),
                notes="Списание на обвалку по акту АКТ-ОБВ-001",
                custom_attributes={"act_number": "АКТ-ОБВ-001"},
            )
        )

        # Выходные партии с обвалки (1.1.1, 1.1.2, 1.1.3), приняты на СГП (+60 кг к 30 кг = 90 кг)
        boning_outputs = [
            {"prod": prod_file, "code": "1.1.1", "name": "Филе", "seq": 1},
            {"prod": prod_golen, "code": "1.1.2", "name": "Голень", "seq": 2},
            {"prod": prod_krylo, "code": "1.1.3", "name": "Крыло", "seq": 3},
        ]
        for b_out in boning_outputs:
            p_out_id = uuid.uuid4()
            p_out = Passport(
                id=p_out_id,
                passport_code=b_out["code"],
                lineage_path=f"1.1.{b_out['seq']}",
                qr_payload=f"PKZ:{b_out['code']}",
                root_passport_id=p1_id,
                parent_passport_id=p1_1.id,
                processing_act_id=act1.id,
                child_seq=0,
                product_id=b_out["prod"].id,
                batch_number="АКТ-ОБВ-001",
                production_date=today,
                current_state="Охлажденное",
                current_product_type="Г.П.",
                initial_qty=Decimal("60.000"),
                current_qty=Decimal("60.000"),
                current_store_id=fgs_store.id,
                pending_target_store_id=None,
                current_storage_responsible="Каримов Ф.Х.",
                status=PassportStatus.IN_STOCK.value,
                custom_attributes={},
                created_by_operator_id=admin.id,
                arrived_at_store_at=now_utc - timedelta(hours=6),
                created_at=now_utc - timedelta(hours=7),
                updated_at=now_utc - timedelta(hours=6),
            )
            db.add(p_out)
            await db.flush()

            # Событие выхода из обвалки и приемки на СГП
            db.add(
                PassportEvent(
                    passport_id=p_out.id,
                    event_type=PassportEventType.PROCESSING_PRODUCE.value,
                    state_snapshot="Охлажденное",
                    product_type_snapshot="Г.П.",
                    product_name_snapshot=b_out["name"],
                    barcode_qr_snapshot=f"{b_out['prod'].barcode} / PKZ:{b_out['code']}",
                    qty_snapshot=Decimal("60.000"),
                    qty_delta=Decimal("60.000"),
                    batch_number_snapshot="АКТ-ОБВ-001",
                    production_date_snapshot=today,
                    storage_responsible_snapshot="Каримов Ф.Х.",
                    registered_at=now_utc - timedelta(hours=6),
                    operator_id=admin.id,
                    operator_name_snapshot=admin.full_name,
                    from_location_name=prod_store.name,
                    from_store_id=prod_store.id,
                    to_location_name=fgs_store.name,
                    to_store_id=fgs_store.id,
                    balance_before_store=Decimal("30.000"),
                    balance_after_store=Decimal("90.000"),
                    notes=f"Выпуск готовой продукции {b_out['name']} по акту АКТ-ОБВ-001, приемка на СГП",
                    custom_attributes={"act_number": "АКТ-ОБВ-001"},
                )
            )

        # Событие 3 на родителе № 1: Выделение 300 кг в адрес Склада сырья -> рождение 1.2
        db.add(
            PassportEvent(
                passport_id=p1.id,
                event_type=PassportEventType.SPLIT_OUT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:1",
                qty_snapshot=Decimal("300.000"),
                qty_delta=Decimal("-300.000"),
                batch_number_snapshot="ПАРТИЯ-2026-001",
                production_date_snapshot=today,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(hours=8),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("500.000"),
                balance_after_store=Decimal("200.000"),
                state_changed_from=None,
                fifo_bypassed=False,
                recommended_passport_code=None,
                notes="Частичное дробление: выдача 300 кг в адрес Склада сырья (создана партия 1.2)",
                custom_attributes={},
            )
        )

        # Партия 1.2: 300 кг передано на Склад сырья со сменой состояния на Заморозку, усушка -1.5 кг -> остаток 298.5 кг
        p1_2 = Passport(
            id=uuid.uuid4(),
            passport_code="1.2",
            lineage_path="1.2",
            qr_payload="PKZ:1.2",
            root_passport_id=p1_id,
            parent_passport_id=p1_id,
            processing_act_id=None,
            child_seq=0,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-001",
            production_date=today,
            current_state="Заморозка",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("300.000"),
            current_qty=Decimal("298.500"),
            current_store_id=raw_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Назаров Б.",
            status=PassportStatus.IN_STOCK.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(hours=5),
            created_at=now_utc - timedelta(hours=8),
            updated_at=now_utc - timedelta(hours=5),
        )
        db.add(p1_2)
        await db.flush()

        db.add(
            PassportEvent(
                passport_id=p1_2.id,
                event_type=PassportEventType.DISPATCH.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:1.2",
                qty_snapshot=Decimal("300.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-001",
                production_date_snapshot=today,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(hours=8),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("0.000"),
                balance_after_store=Decimal("0.000"),
                notes="Отправка с ССП на Склад сырья (планируется заморозка)",
                custom_attributes={},
            )
        )
        db.add(
            PassportEvent(
                passport_id=p1_2.id,
                event_type=PassportEventType.ACCEPT_RECEIPT.value,
                state_snapshot="Заморозка",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:1.2",
                qty_snapshot=Decimal("298.500"),
                qty_delta=Decimal("-1.500"),
                batch_number_snapshot="ПАРТИЯ-2026-001",
                production_date_snapshot=today,
                storage_responsible_snapshot="Назаров Б.",
                registered_at=now_utc - timedelta(hours=5),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("0.000"),
                balance_after_store=Decimal("298.500"),
                state_changed_from="Охлажденное",
                fifo_bypassed=False,
                recommended_passport_code=None,
                notes="Приемка на Складе сырья: смена состояния на Заморозку, усушка -1.5 кг",
                custom_attributes={},
            )
        )

    # -------------------------------------------------------------------------
    # ЦЕПОЧКА 2: Очередность ранней партии (FIFO) и партия в пути
    # Корневая партия № 2 (600 кг, 19.11.2026) -> 2.1 (ранняя), 2.2 (поздняя), 2.3 (в пути)
    # -------------------------------------------------------------------------
    p2 = (await db.execute(select(Passport).where(Passport.passport_code == "2"))).scalar_one_or_none()
    if not p2:
        p2_id = uuid.uuid4()
        date_p2 = today - timedelta(days=5)  # 19.11.2026
        # 600 кг. Отправлено: 200 (в 2.1) + 200 (в 2.2) + 150 (в 2.3). Остаток на ССП: 50 кг.
        p2 = Passport(
            id=p2_id,
            passport_code="2",
            lineage_path="2",
            qr_payload="PKZ:2",
            root_passport_id=p2_id,
            parent_passport_id=None,
            processing_act_id=None,
            child_seq=3,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-002",
            production_date=date_p2,
            current_state="Охлажденное",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("600.000"),
            current_qty=Decimal("50.000"),
            current_store_id=ssp_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Иванов А.И.",
            status=PassportStatus.IN_STOCK.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(days=5),
            created_at=now_utc - timedelta(days=5),
            updated_at=now_utc - timedelta(days=1),
        )
        db.add(p2)
        await db.flush()

        # События на родителе № 2:
        db.add(
            PassportEvent(
                passport_id=p2.id,
                event_type=PassportEventType.INITIAL_RECEIPT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:2",
                qty_snapshot=Decimal("600.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-002",
                production_date_snapshot=date_p2,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(days=5),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                to_location_name=ssp_store.name,
                to_store_id=ssp_store.id,
                from_location_name="Птицефабрика №1 (Поставщик)",
                from_store_id=None,
                balance_before_store=Decimal("200.000"),
                balance_after_store=Decimal("800.000"),
                notes="Приемка партии сырья № 2",
                custom_attributes={},
            )
        )
        # Выделение 2.1 (200 кг)
        db.add(
            PassportEvent(
                passport_id=p2.id,
                event_type=PassportEventType.SPLIT_OUT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:2",
                qty_snapshot=Decimal("200.000"),
                qty_delta=Decimal("-200.000"),
                batch_number_snapshot="ПАРТИЯ-2026-002",
                production_date_snapshot=date_p2,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(days=3),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("600.000"),
                balance_after_store=Decimal("400.000"),
                notes="Выделение партии 2.1 на Склад сырья",
                custom_attributes={},
            )
        )
        # Выделение 2.2 (200 кг)
        db.add(
            PassportEvent(
                passport_id=p2.id,
                event_type=PassportEventType.SPLIT_OUT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:2",
                qty_snapshot=Decimal("200.000"),
                qty_delta=Decimal("-200.000"),
                batch_number_snapshot="ПАРТИЯ-2026-002",
                production_date_snapshot=date_p2,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(days=2),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("400.000"),
                balance_after_store=Decimal("200.000"),
                notes="Выделение партии 2.2 на Склад сырья",
                custom_attributes={},
            )
        )
        # Выделение 2.3 (150 кг, отправлена и в пути)
        db.add(
            PassportEvent(
                passport_id=p2.id,
                event_type=PassportEventType.SPLIT_OUT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:2",
                qty_snapshot=Decimal("150.000"),
                qty_delta=Decimal("-150.000"),
                batch_number_snapshot="ПАРТИЯ-2026-002",
                production_date_snapshot=date_p2,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(hours=3),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("200.000"),
                balance_after_store=Decimal("50.000"),
                notes="Выделение партии 2.3 на Склад сырья (в пути)",
                custom_attributes={},
            )
        )

        # Партия 2.1 (ранняя: 19.11, прибыла 3 дня назад на Склад сырья -> Отправить первым)
        p2_1 = Passport(
            id=uuid.uuid4(),
            passport_code="2.1",
            lineage_path="2.1",
            qr_payload="PKZ:2.1",
            root_passport_id=p2_id,
            parent_passport_id=p2_id,
            processing_act_id=None,
            child_seq=0,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-002",
            production_date=date_p2,
            current_state="Охлажденное",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("200.000"),
            current_qty=Decimal("200.000"),
            current_store_id=raw_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Назаров Б.",
            status=PassportStatus.IN_STOCK.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(days=3),
            created_at=now_utc - timedelta(days=3),
            updated_at=now_utc - timedelta(days=3),
        )
        db.add(p2_1)
        await db.flush()

        db.add(
            PassportEvent(
                passport_id=p2_1.id,
                event_type=PassportEventType.ACCEPT_RECEIPT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:2.1",
                qty_snapshot=Decimal("200.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-002",
                production_date_snapshot=date_p2,
                storage_responsible_snapshot="Назаров Б.",
                registered_at=now_utc - timedelta(days=3),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("298.500"),
                balance_after_store=Decimal("498.500"),
                notes="Принято на Складе сырья (ранняя партия от 19.11.2026)",
                custom_attributes={},
            )
        )

        # Партия 2.2 (поздняя: дата изг. 20.11, прибыла 1 день назад на Склад сырья -> должна подсказывать перейти к 2.1)
        date_p2_2 = today - timedelta(days=4)  # 20.11.2026
        p2_2 = Passport(
            id=uuid.uuid4(),
            passport_code="2.2",
            lineage_path="2.2",
            qr_payload="PKZ:2.2",
            root_passport_id=p2_id,
            parent_passport_id=p2_id,
            processing_act_id=None,
            child_seq=0,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-002-B",
            production_date=date_p2_2,
            current_state="Охлажденное",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("200.000"),
            current_qty=Decimal("200.000"),
            current_store_id=raw_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Назаров Б.",
            status=PassportStatus.IN_STOCK.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(days=1),
            created_at=now_utc - timedelta(days=2),
            updated_at=now_utc - timedelta(days=1),
        )
        db.add(p2_2)
        await db.flush()

        db.add(
            PassportEvent(
                passport_id=p2_2.id,
                event_type=PassportEventType.ACCEPT_RECEIPT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:2.2",
                qty_snapshot=Decimal("200.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-002-B",
                production_date_snapshot=date_p2_2,
                storage_responsible_snapshot="Назаров Б.",
                registered_at=now_utc - timedelta(days=1),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("498.500"),
                balance_after_store=Decimal("698.500"),
                notes="Принято на Складе сырья (более поздняя партия от 20.11.2026)",
                custom_attributes={},
            )
        )

        # Партия 2.3 (в пути IN_TRANSIT на Склад сырья -> видна в «Ожидает принятия»)
        p2_3 = Passport(
            id=uuid.uuid4(),
            passport_code="2.3",
            lineage_path="2.3",
            qr_payload="PKZ:2.3",
            root_passport_id=p2_id,
            parent_passport_id=p2_id,
            processing_act_id=None,
            child_seq=0,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-002-C",
            production_date=today - timedelta(days=3),
            current_state="Охлажденное",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("150.000"),
            current_qty=Decimal("150.000"),
            current_store_id=ssp_store.id,
            pending_target_store_id=raw_store.id,
            current_storage_responsible="Иванов А.И.",
            status=PassportStatus.IN_TRANSIT.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(hours=3),
            created_at=now_utc - timedelta(hours=3),
            updated_at=now_utc - timedelta(hours=3),
        )
        db.add(p2_3)
        await db.flush()

        db.add(
            PassportEvent(
                passport_id=p2_3.id,
                event_type=PassportEventType.DISPATCH.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:2.3",
                qty_snapshot=Decimal("150.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-002-C",
                production_date_snapshot=today - timedelta(days=3),
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(hours=3),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("0.000"),
                balance_after_store=Decimal("0.000"),
                notes="Отправлена с ССП в адрес Склада сырья, ожидает фактической приемки",
                custom_attributes={},
            )
        )

    # -------------------------------------------------------------------------
    # ЦЕПОЧКА 3: Суб-дробление (1 -> 1.1 -> 1.1.1) и готовая к обвалке партия в цехе
    # Корневая партия № 3 (500 кг, 17.11.2026, Поставщик: Птицефабрика №2)
    # -------------------------------------------------------------------------
    p3 = (await db.execute(select(Passport).where(Passport.passport_code == "3"))).scalar_one_or_none()
    if not p3:
        p3_id = uuid.uuid4()
        date_p3 = today - timedelta(days=7)  # 17.11.2026
        # 500 кг. Отправлено: 300 кг (в 3.1). Остаток на ССП: 200 кг.
        p3 = Passport(
            id=p3_id,
            passport_code="3",
            lineage_path="3",
            qr_payload="PKZ:3",
            root_passport_id=p3_id,
            parent_passport_id=None,
            processing_act_id=None,
            child_seq=1,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-003",
            production_date=date_p3,
            current_state="Охлажденное",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("500.000"),
            current_qty=Decimal("200.000"),
            current_store_id=ssp_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Иванов А.И.",
            status=PassportStatus.IN_STOCK.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(days=6),
            created_at=now_utc - timedelta(days=6),
            updated_at=now_utc - timedelta(days=4),
        )
        db.add(p3)
        await db.flush()

        # События на родителе № 3:
        db.add(
            PassportEvent(
                passport_id=p3.id,
                event_type=PassportEventType.INITIAL_RECEIPT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:3",
                qty_snapshot=Decimal("500.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-003",
                production_date_snapshot=date_p3,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(days=6),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                to_location_name=ssp_store.name,
                to_store_id=ssp_store.id,
                from_location_name="Птицефабрика №2",
                from_store_id=None,
                balance_before_store=Decimal("250.000"),
                balance_after_store=Decimal("750.000"),
                notes="Приемка сырья с Птицефабрики №2",
                custom_attributes={},
            )
        )
        db.add(
            PassportEvent(
                passport_id=p3.id,
                event_type=PassportEventType.SPLIT_OUT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:3",
                qty_snapshot=Decimal("300.000"),
                qty_delta=Decimal("-300.000"),
                batch_number_snapshot="ПАРТИЯ-2026-003",
                production_date_snapshot=date_p3,
                storage_responsible_snapshot="Иванов А.И.",
                registered_at=now_utc - timedelta(days=4),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("500.000"),
                balance_after_store=Decimal("200.000"),
                notes="Выделение 300 кг на Склад сырья (партия 3.1 под заморозку)",
                custom_attributes={},
            )
        )

        # Партия 3.1: 300 кг на Склад сырья со сменой состояния на Заморозку, усушка -2.5 кг -> 297.5 кг принято.
        # Далее суб-дробление:
        # - 150 кг отправлено в Обвалку (3.1.1, принята)
        # - 100 кг отправлено в Обвалку (3.1.2, в пути)
        # Остаток на Складе сырья: 297.5 - 150 - 100 = 47.5 кг!
        p3_1_id = uuid.uuid4()
        p3_1 = Passport(
            id=p3_1_id,
            passport_code="3.1",
            lineage_path="3.1",
            qr_payload="PKZ:3.1",
            root_passport_id=p3_id,
            parent_passport_id=p3_id,
            processing_act_id=None,
            child_seq=2,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-003",
            production_date=date_p3,
            current_state="Заморозка",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("300.000"),
            current_qty=Decimal("47.500"),
            current_store_id=raw_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Назаров Б.",
            status=PassportStatus.IN_STOCK.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(days=2),
            created_at=now_utc - timedelta(days=4),
            updated_at=now_utc - timedelta(hours=4),
        )
        db.add(p3_1)
        await db.flush()

        # События на 3.1:
        # a) Приемка 297.5 кг со сменой на Заморозку
        db.add(
            PassportEvent(
                passport_id=p3_1.id,
                event_type=PassportEventType.ACCEPT_RECEIPT.value,
                state_snapshot="Заморозка",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:3.1",
                qty_snapshot=Decimal("297.500"),
                qty_delta=Decimal("-2.500"),
                batch_number_snapshot="ПАРТИЯ-2026-003",
                production_date_snapshot=date_p3,
                storage_responsible_snapshot="Назаров Б.",
                registered_at=now_utc - timedelta(days=2),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=ssp_store.name,
                from_store_id=ssp_store.id,
                to_location_name=raw_store.name,
                to_store_id=raw_store.id,
                balance_before_store=Decimal("698.500"),
                balance_after_store=Decimal("996.000"),
                state_changed_from="Охлажденное",
                notes="Принято на Складе сырья: перевод в Заморозку, усушка -2.5 кг",
                custom_attributes={},
            )
        )
        # b) Суб-дробление 150 кг в Обвалку (3.1.1)
        db.add(
            PassportEvent(
                passport_id=p3_1.id,
                event_type=PassportEventType.SPLIT_OUT.value,
                state_snapshot="Заморозка",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:3.1",
                qty_snapshot=Decimal("150.000"),
                qty_delta=Decimal("-150.000"),
                batch_number_snapshot="ПАРТИЯ-2026-003",
                production_date_snapshot=date_p3,
                storage_responsible_snapshot="Назаров Б.",
                registered_at=now_utc - timedelta(hours=10),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=raw_store.name,
                from_store_id=raw_store.id,
                to_location_name=prod_store.name,
                to_store_id=prod_store.id,
                balance_before_store=Decimal("297.500"),
                balance_after_store=Decimal("147.500"),
                notes="Суб-дробление: 150 кг в Цех обвалки (партия 3.1.1)",
                custom_attributes={},
            )
        )
        # c) Суб-дробление 100 кг в Обвалку (3.1.2)
        db.add(
            PassportEvent(
                passport_id=p3_1.id,
                event_type=PassportEventType.SPLIT_OUT.value,
                state_snapshot="Заморозка",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:3.1",
                qty_snapshot=Decimal("100.000"),
                qty_delta=Decimal("-100.000"),
                batch_number_snapshot="ПАРТИЯ-2026-003",
                production_date_snapshot=date_p3,
                storage_responsible_snapshot="Назаров Б.",
                registered_at=now_utc - timedelta(hours=4),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=raw_store.name,
                from_store_id=raw_store.id,
                to_location_name=prod_store.name,
                to_store_id=prod_store.id,
                balance_before_store=Decimal("147.500"),
                balance_after_store=Decimal("47.500"),
                notes="Суб-дробление: 100 кг в Цех обвалки (партия 3.1.2 в пути)",
                custom_attributes={},
            )
        )

        # Партия 3.1.1 (150 кг, Заморозка, принята в цехе со статусом IN_PRODUCTION, готова к обвалке в UI!)
        p3_1_1 = Passport(
            id=uuid.uuid4(),
            passport_code="3.1.1",
            lineage_path="3.1.1",
            qr_payload="PKZ:3.1.1",
            root_passport_id=p3_id,
            parent_passport_id=p3_1.id,
            processing_act_id=None,
            child_seq=0,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-003",
            production_date=date_p3,
            current_state="Заморозка",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("150.000"),
            current_qty=Decimal("150.000"),
            current_store_id=prod_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Раджабов Д.",
            status=PassportStatus.IN_PRODUCTION.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(hours=9),
            created_at=now_utc - timedelta(hours=10),
            updated_at=now_utc - timedelta(hours=9),
        )
        db.add(p3_1_1)
        await db.flush()

        db.add(
            PassportEvent(
                passport_id=p3_1_1.id,
                event_type=PassportEventType.ACCEPT_RECEIPT.value,
                state_snapshot="Заморозка",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:3.1.1",
                qty_snapshot=Decimal("150.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-003",
                production_date_snapshot=date_p3,
                storage_responsible_snapshot="Раджабов Д.",
                registered_at=now_utc - timedelta(hours=9),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=raw_store.name,
                from_store_id=raw_store.id,
                to_location_name=prod_store.name,
                to_store_id=prod_store.id,
                balance_before_store=Decimal("0.000"),
                balance_after_store=Decimal("150.000"),
                notes="Принято в Цехе обвалки в работу (статус: В производстве)",
                custom_attributes={},
            )
        )

        # Партия 3.1.2 (100 кг, Заморозка, в пути IN_TRANSIT в цех Обвалки -> видна в «Ожидает принятия» для Обвалки!)
        p3_1_2 = Passport(
            id=uuid.uuid4(),
            passport_code="3.1.2",
            lineage_path="3.1.2",
            qr_payload="PKZ:3.1.2",
            root_passport_id=p3_id,
            parent_passport_id=p3_1.id,
            processing_act_id=None,
            child_seq=0,
            product_id=prod_tushka.id,
            batch_number="ПАРТИЯ-2026-003",
            production_date=date_p3,
            current_state="Заморозка",
            current_product_type="Сырье пром.",
            initial_qty=Decimal("100.000"),
            current_qty=Decimal("100.000"),
            current_store_id=raw_store.id,
            pending_target_store_id=prod_store.id,
            current_storage_responsible="Назаров Б.",
            status=PassportStatus.IN_TRANSIT.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(hours=4),
            created_at=now_utc - timedelta(hours=4),
            updated_at=now_utc - timedelta(hours=4),
        )
        db.add(p3_1_2)
        await db.flush()

        db.add(
            PassportEvent(
                passport_id=p3_1_2.id,
                event_type=PassportEventType.DISPATCH.value,
                state_snapshot="Заморозка",
                product_type_snapshot="Сырье пром.",
                product_name_snapshot=prod_tushka.name,
                barcode_qr_snapshot=f"{prod_tushka.barcode} / PKZ:3.1.2",
                qty_snapshot=Decimal("100.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-2026-003",
                production_date_snapshot=date_p3,
                storage_responsible_snapshot="Назаров Б.",
                registered_at=now_utc - timedelta(hours=4),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                from_location_name=raw_store.name,
                from_store_id=raw_store.id,
                to_location_name=prod_store.name,
                to_store_id=prod_store.id,
                balance_before_store=Decimal("0.000"),
                balance_after_store=Decimal("0.000"),
                notes="Отправлено со Склада сырья в Цех обвалки, ожидает подтверждения приема",
                custom_attributes={},
            )
        )

    # -------------------------------------------------------------------------
    # ЦЕПОЧКА 4: Штучный товар (Вода Хаёт 0.5 литров, шт) для проверки очередей
    # Партия ВОДА-01 (100 шт, 15.11) и ВОДА-02 (50 шт, 21.11) на СГП
    # -------------------------------------------------------------------------
    p_w1 = (await db.execute(select(Passport).where(Passport.passport_code == "ВОДА-01"))).scalar_one_or_none()
    if not p_w1:
        p_w1_id = uuid.uuid4()
        date_w1 = today - timedelta(days=9)  # 15.11.2026
        p_w1 = Passport(
            id=p_w1_id,
            passport_code="ВОДА-01",
            lineage_path="ВОДА-01",
            qr_payload="PKZ:ВОДА-01",
            root_passport_id=p_w1_id,
            parent_passport_id=None,
            processing_act_id=None,
            child_seq=0,
            product_id=prod_water.id,
            batch_number="ПАРТИЯ-ВОДА-001",
            production_date=date_w1,
            current_state="Охлажденное",
            current_product_type="Г.П.",
            initial_qty=Decimal("100.000"),
            current_qty=Decimal("100.000"),
            current_store_id=fgs_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Каримов Ф.Х.",
            status=PassportStatus.IN_STOCK.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(days=5),
            created_at=now_utc - timedelta(days=5),
            updated_at=now_utc - timedelta(days=5),
        )
        db.add(p_w1)
        await db.flush()

        db.add(
            PassportEvent(
                passport_id=p_w1.id,
                event_type=PassportEventType.INITIAL_RECEIPT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Г.П.",
                product_name_snapshot=prod_water.name,
                barcode_qr_snapshot=f"{prod_water.barcode} / PKZ:ВОДА-01",
                qty_snapshot=Decimal("100.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-ВОДА-001",
                production_date_snapshot=date_w1,
                storage_responsible_snapshot="Каримов Ф.Х.",
                registered_at=now_utc - timedelta(days=5),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                to_location_name=fgs_store.name,
                to_store_id=fgs_store.id,
                from_location_name="Завод напитков Хаёт",
                from_store_id=None,
                balance_before_store=Decimal("0.000"),
                balance_after_store=Decimal("100.000"),
                notes="Поступление штучной продукции: Вода Хаёт 0.5л (100 шт)",
                custom_attributes={},
            )
        )

    p_w2 = (await db.execute(select(Passport).where(Passport.passport_code == "ВОДА-02"))).scalar_one_or_none()
    if not p_w2:
        p_w2_id = uuid.uuid4()
        date_w2 = today - timedelta(days=3)  # 21.11.2026
        p_w2 = Passport(
            id=p_w2_id,
            passport_code="ВОДА-02",
            lineage_path="ВОДА-02",
            qr_payload="PKZ:ВОДА-02",
            root_passport_id=p_w2_id,
            parent_passport_id=None,
            processing_act_id=None,
            child_seq=0,
            product_id=prod_water.id,
            batch_number="ПАРТИЯ-ВОДА-002",
            production_date=date_w2,
            current_state="Охлажденное",
            current_product_type="Г.П.",
            initial_qty=Decimal("50.000"),
            current_qty=Decimal("50.000"),
            current_store_id=fgs_store.id,
            pending_target_store_id=None,
            current_storage_responsible="Каримов Ф.Х.",
            status=PassportStatus.IN_STOCK.value,
            custom_attributes={},
            created_by_operator_id=admin.id,
            arrived_at_store_at=now_utc - timedelta(days=1),
            created_at=now_utc - timedelta(days=1),
            updated_at=now_utc - timedelta(days=1),
        )
        db.add(p_w2)
        await db.flush()

        db.add(
            PassportEvent(
                passport_id=p_w2.id,
                event_type=PassportEventType.INITIAL_RECEIPT.value,
                state_snapshot="Охлажденное",
                product_type_snapshot="Г.П.",
                product_name_snapshot=prod_water.name,
                barcode_qr_snapshot=f"{prod_water.barcode} / PKZ:ВОДА-02",
                qty_snapshot=Decimal("50.000"),
                qty_delta=Decimal("0.000"),
                batch_number_snapshot="ПАРТИЯ-ВОДА-002",
                production_date_snapshot=date_w2,
                storage_responsible_snapshot="Каримов Ф.Х.",
                registered_at=now_utc - timedelta(days=1),
                operator_id=admin.id,
                operator_name_snapshot=admin.full_name,
                to_location_name=fgs_store.name,
                to_store_id=fgs_store.id,
                from_location_name="Завод напитков Хаёт",
                from_store_id=None,
                balance_before_store=Decimal("100.000"),
                balance_after_store=Decimal("150.000"),
                notes="Поступление штучной продукции: Вода Хаёт 0.5л (50 шт)",
                custom_attributes={},
            )
        )

    # Обновление агрегированных остатков в products.current_stock_base
    await db.execute(text("""
        UPDATE products
        SET current_stock_base = COALESCE((
            SELECT SUM(passports.current_qty)
            FROM passports
            WHERE passports.product_id = products.id
              AND passports.status IN ('IN_STOCK', 'IN_PRODUCTION')
              AND passports.current_qty > 0
        ), 0)
    """))

    # Системный лог аудита
    db.add(
        AuditLog(
            user_id=admin.id,
            action="SYSTEM_INIT",
            entity="SYSTEM",
            entity_id=None,
            payload={"message": "Чистая инициализация производства Pokiza с 4 длинными цепочками"},
        )
    )

    await db.commit()


async def _has_existing_data(db: AsyncSession) -> bool:
    """Return True if any core seeded table already contains at least one record."""
    for model in (Store, User, Product, Passport):
        res = await db.execute(select(model.id).limit(1))
        if res.scalar_one_or_none() is not None:
            return True
    return False


async def seed_database(db: AsyncSession) -> None:
    if await _has_existing_data(db):
        return
    await seed_clean_production_data(db, reset_all=False)


if __name__ == "__main__":
    import asyncio
    from app.db.session import AsyncSessionLocal

    async def main() -> None:
        async with AsyncSessionLocal() as session:
            await seed_clean_production_data(session, reset_all=True)
            print("Successfully executed clean production seed with 4 realistic supply chains!")

    asyncio.run(main())
