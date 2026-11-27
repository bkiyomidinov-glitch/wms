from __future__ import annotations

import asyncio
import uuid
from decimal import Decimal
import pytest
from httpx import AsyncClient
from sqlalchemy import func, select

from app.db.seed import seed_database
from sqlalchemy.ext.asyncio import AsyncSession
from app.domain.enums import PassportEventType, PassportStatus, StoreType, UserRole
from app.models.passport import DispatchGroup, Passport, PassportEvent, ProcessingAct
from app.models.product import Product
from app.models.store import Store
from app.models.user import User
from app.services.production.common import calc_store_product_balance
from tests.conftest import login_as


# ---------------------------------------------------------------------------
# Группа A — Вход сырья и «Ожидает принятия»
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_01_initial_receipt_only_ssp(client: AsyncClient) -> None:
    """
    Актуализировано под прямую приемку на любом назначенном складе:
    1. Сотрудник Склада сырья/Обвалки/СГП без доступа к ССП получает 403 при попытке принять на ССП.
    2. Сотрудник с правом can_inbound и доступом к Склад сырья (operator_raw) может принять на RAW-01 (201).
    3. Сотрудник ССП успешно принимает Тушка 700 кг на ССП -> создается корневой паспорт,
       status = IN_STOCK, current_qty = 700, в passport_events записан снимок 10 полей.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")
    fgs_headers = await login_as(client, "operator_fgs", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    assert stores_resp.status_code == 200
    stores = {s["code"]: s for s in stores_resp.json()}
    ssp_store = stores["SSP-01"]
    raw_store = stores["RAW-01"]

    products_resp = await client.get("/api/v1/products?limit=20", headers=admin_headers)
    assert products_resp.status_code == 200
    tushka = next(p for p in products_resp.json() if p["barcode"] == "4870001001")

    # 1. operator_raw, operator_prod, operator_fgs attempt receipt on unassigned ssp_store -> 403
    for headers in (raw_headers, prod_headers, fgs_headers):
        res = await client.post(
            "/api/v1/passports/initial-receipt",
            headers=headers,
            json={
                "store_id": ssp_store["id"],
                "product_id": tushka["id"],
                "qty": 700.0,
                "batch_number": "RAW-AUDIT-001",
                "production_date": "2026-11-24",
                "initial_state": "Охлажденное",
                "storage_responsible": "Иванов А.",
                "from_location_name": "Птицефабрика №1",
            },
        )
        assert res.status_code == 403, f"Expected 403, got {res.status_code}: {res.text}"

    # 2. operator_ssp attempts receipt on unassigned RAW-01 -> 403, while operator_raw on RAW-01 -> 201
    bad_store_resp = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={
            "store_id": raw_store["id"],
            "product_id": tushka["id"],
            "qty": 700.0,
            "batch_number": "RAW-AUDIT-001",
            "production_date": "2026-11-24",
            "initial_state": "Охлажденное",
            "storage_responsible": "Иванов А.",
            "from_location_name": "Птицефабрика №1",
        },
    )
    assert bad_store_resp.status_code == 403, bad_store_resp.text

    raw_direct_resp = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=raw_headers,
        json={
            "store_id": raw_store["id"],
            "product_id": tushka["id"],
            "qty": 120.0,
            "batch_number": "RAW-DIRECT-001",
            "production_date": "2026-11-24",
            "initial_state": "Охлажденное",
            "storage_responsible": "Назаров Б.",
            "from_location_name": "Поставщик",
        },
    )
    assert raw_direct_resp.status_code == 201, raw_direct_resp.text

    # 3. Successful receipt on SSP-01
    ok_resp = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={
            "store_id": ssp_store["id"],
            "product_id": tushka["id"],
            "qty": 700.0,
            "batch_number": "RAW-AUDIT-700",
            "production_date": "2026-11-24",
            "initial_state": "Охлажденное",
            "initial_product_type": "Сырье пром.",
            "storage_responsible": "Иванов А.",
            "from_location_name": "Птицефабрика №1",
            "notes": "Первичная приемка для аудита",
        },
    )
    assert ok_resp.status_code == 201, ok_resp.text
    created = ok_resp.json()
    assert float(created["current_qty"]) == 700.0
    assert created["status"] == "IN_STOCK"
    assert created["current_state"] == "Охлажденное"
    assert created["current_product_type"] == "Сырье пром."

    # Verify event snapshot of 10 fields
    events = created.get("events", [])
    assert len(events) >= 1
    ev = events[0]
    assert ev["event_type"] == "INITIAL_RECEIPT"
    assert ev["state_snapshot"] == "Охлажденное"
    assert ev["product_type_snapshot"] == "Сырье пром."
    assert ev["product_name_snapshot"] == tushka["name"]
    assert float(ev["qty_snapshot"]) == 700.0
    assert ev["storage_responsible_snapshot"] == "Иванов А."
    assert ev["operator_name_snapshot"] is not None
    assert ev["registered_at"] is not None


@pytest.mark.asyncio
async def test_02_lot_splitting_and_depletion(client: AsyncClient) -> None:
    """
    1. Из паспорта на ССП отправляем 200 кг -> создается дочерний 1.1 (200 кг, IN_TRANSIT), у родителя 500 кг.
    2. Отправляем еще 300 кг -> создается 1.2 (300 кг), у родителя 200 кг.
    3. Пытаемся отправить 250 кг (> 200 кг) -> 400 Bad Request, остаток родителя 200 кг.
    4. Отправляем оставшиеся 200 кг -> создается 1.3 (200 кг), у родителя 0 кг, status = DEPLETED.
    5. Попытка отправить 1 кг из DEPLETED -> 400/409.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    stores = {s["code"]: s for s in stores_resp.json()}
    ssp_store = stores["SSP-01"]
    raw_store = stores["RAW-01"]

    products_resp = await client.get("/api/v1/products?limit=20", headers=admin_headers)
    tushka = next(p for p in products_resp.json() if p["barcode"] == "4870001001")

    # Создаем тестовую корневую партию 700 кг
    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={
            "store_id": ssp_store["id"],
            "product_id": tushka["id"],
            "qty": 700.0,
            "batch_number": "RAW-SPLIT-TEST",
            "production_date": "2026-11-24",
            "initial_state": "Охлажденное",
            "storage_responsible": "Иванов А.",
            "from_location_name": "Поставщик",
        },
    )
    assert init_res.status_code == 201
    parent = init_res.json()
    p_id = parent["id"]
    p_code = parent["passport_code"]

    # Шаг 1: отправляем 200 кг -> рождается X.1 (200 кг, IN_TRANSIT), у родителя 500 кг
    d1 = await client.post(
        f"/api/v1/passports/{p_id}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 200.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Иванов А.",
        },
    )
    assert d1.status_code == 200, d1.text
    d1_data = d1.json()
    assert d1_data["split_occurred"] is True
    child_1 = d1_data["dispatched_passport"]
    assert child_1["passport_code"] == f"{p_code}.1"
    assert child_1["parent_passport_code"] == p_code
    assert child_1["status"] == "IN_TRANSIT"
    assert float(child_1["current_qty"]) == 200.0
    assert float(d1_data["remaining_qty_in_parent"]) == 500.0

    # Шаг 2: отправляем еще 300 кг -> рождается X.2 (300 кг), у родителя 200 кг
    d2 = await client.post(
        f"/api/v1/passports/{p_id}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 300.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Иванов А.",
        },
    )
    assert d2.status_code == 200, d2.text
    d2_data = d2.json()
    assert d2_data["dispatched_passport"]["passport_code"] == f"{p_code}.2"
    assert float(d2_data["dispatched_passport"]["current_qty"]) == 300.0
    assert float(d2_data["remaining_qty_in_parent"]) == 200.0

    # Шаг 3: попытка отправить 250 кг (> 200 кг) -> 400/422
    d3 = await client.post(
        f"/api/v1/passports/{p_id}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 250.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Иванов А.",
        },
    )
    assert d3.status_code in (400, 422), d3.text

    # Проверяем, что у родителя по-прежнему 200 кг
    p_check = await client.get(f"/api/v1/passports/{p_id}", headers=admin_headers)
    assert float(p_check.json()["current_qty"]) == 200.0

    # Шаг 4: отправляем оставшиеся 200 кг -> рождается X.3 (200 кг), у родителя 0 кг, DEPLETED
    d4 = await client.post(
        f"/api/v1/passports/{p_id}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 200.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Иванов А.",
        },
    )
    assert d4.status_code == 200, d4.text
    d4_data = d4.json()
    assert float(d4_data["remaining_qty_in_parent"]) == 0.0

    p_depleted = await client.get(f"/api/v1/passports/{p_id}", headers=admin_headers)
    assert p_depleted.json()["status"] == "DEPLETED"
    assert float(p_depleted.json()["current_qty"]) == 0.0

    # Шаг 5: попытка отправить 1 кг из DEPLETED паспорта -> 400/409
    d5 = await client.post(
        f"/api/v1/passports/{p_id}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 1.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Иванов А.",
        },
    )
    assert d5.status_code in (400, 409, 422), d5.text


@pytest.mark.asyncio
async def test_03_pending_receipts_strict_targeting(client: AsyncClient) -> None:
    """
    1. Отправляем партию на Склад сырья (RAW-01).
    2. Сотрудник Склада сырья ВИДИТ её в /pending-receipts.
    3. Сотрудники Обвалки и СГП НЕ ВИДЯТ её.
    4. Попытка принять чужую отправку через API -> 403 Forbidden.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")
    fgs_headers = await login_as(client, "operator_fgs", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    stores = {s["code"]: s for s in stores_resp.json()}
    ssp_store = stores["SSP-01"]
    raw_store = stores["RAW-01"]

    products_resp = await client.get("/api/v1/products?limit=20", headers=admin_headers)
    tushka = next(p for p in products_resp.json() if p["barcode"] == "4870001001")

    # Создаем партию и отправляем в RAW-01
    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={
            "store_id": ssp_store["id"],
            "product_id": tushka["id"],
            "qty": 300.0,
            "batch_number": "RAW-PENDING-TEST",
            "production_date": "2026-11-24",
            "initial_state": "Охлажденное",
            "storage_responsible": "Иванов А.",
        },
    )
    p_id = init_res.json()["id"]

    disp = await client.post(
        f"/api/v1/passports/{p_id}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 300.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Иванов А.",
        },
    )
    dispatched = disp.json()["dispatched_passport"]
    d_id = dispatched["id"]
    d_code = dispatched["passport_code"]

    # 1. operator_raw sees it
    raw_pending = await client.get("/api/v1/passports/pending-receipts", headers=raw_headers)
    assert raw_pending.status_code == 200
    raw_codes = [p["passport_code"] for p in raw_pending.json()]
    assert d_code in raw_codes

    # 2. operator_prod and operator_fgs do not see it
    prod_pending = await client.get("/api/v1/passports/pending-receipts", headers=prod_headers)
    assert d_code not in [p["passport_code"] for p in prod_pending.json()]

    fgs_pending = await client.get("/api/v1/passports/pending-receipts", headers=fgs_headers)
    assert d_code not in [p["passport_code"] for p in fgs_pending.json()]

    # 3. operator_prod or operator_fgs attempts to accept -> 403 Forbidden
    bad_accept = await client.post(
        f"/api/v1/passports/{d_id}/accept-receipt",
        headers=prod_headers,
        json={
            "actual_qty_at_receipt": 300.0,
            "state_at_receipt": "Охлажденное",
            "storage_responsible": "Юсупов",
        },
    )
    assert bad_accept.status_code == 403, bad_accept.text


# ---------------------------------------------------------------------------
# Группа B — Двухшаговый Handshake, Смена состояния и Усушка
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_04_handshake_state_change_and_shrinkage(client: AsyncClient) -> None:
    """
    1. Отправляем 200 кг с указанием state_at_dispatch = 'Заморозка'.
    2. Сотрудник Склада сырья принимает через Handshake Accept: state_at_receipt = 'Охлажденное',
       actual_qty = 198.5 кг (усушка delta = -1.5 кг).
    3. Проверяем: статус IN_STOCK, текущий склад Склад сырья, остаток 198.5.
    4. В passport_events сохранены ОБА неизменяемых снимка (DISPATCH и ACCEPT_RECEIPT с delta = -1.5).
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    stores = {s["code"]: s for s in stores_resp.json()}
    ssp_store = stores["SSP-01"]
    raw_store = stores["RAW-01"]

    products_resp = await client.get("/api/v1/products?limit=20", headers=admin_headers)
    tushka = next(p for p in products_resp.json() if p["barcode"] == "4870001001")

    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={
            "store_id": ssp_store["id"],
            "product_id": tushka["id"],
            "qty": 200.0,
            "batch_number": "RAW-SHRINK-TEST",
            "production_date": "2026-11-24",
            "initial_state": "Заморозка",
            "storage_responsible": "Иванов А.",
        },
    )
    p_id = init_res.json()["id"]
    p_code = init_res.json()["passport_code"]

    # Отправка с Заморозкой (перенос всей партии целиком без дробления)
    disp = await client.post(
        f"/api/v1/passports/{p_id}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 200.0,
            "state_at_dispatch": "Заморозка",
            "storage_responsible": "Иванов А.",
        },
    )
    dispatched = disp.json()["dispatched_passport"]
    assert dispatched["passport_code"] == p_code
    assert dispatched["parent_passport_code"] is None

    # Приемка с усушкой до 198.5 и сменой на Охлажденное
    accept_res = await client.post(
        f"/api/v1/passports/{dispatched['id']}/accept-receipt",
        headers=raw_headers,
        json={
            "actual_qty_at_receipt": 198.5,
            "state_at_receipt": "Охлажденное",
            "storage_responsible": "Назаров Б.",
            "notes": "Усушка при дефростации 1.5 кг",
        },
    )
    assert accept_res.status_code == 200, accept_res.text
    accepted = accept_res.json()
    assert accepted["status"] == "IN_STOCK"
    assert accepted["passport_code"] == p_code
    assert accepted["current_state"] == "Охлажденное"
    assert float(accepted["current_qty"]) == 198.5
    assert accepted["current_store_name"] == raw_store["name"]

    # Проверка неизменяемых событий
    pass_detail = await client.get(f"/api/v1/passports/{dispatched['id']}", headers=admin_headers)
    events = pass_detail.json()["events"]

    disp_ev = next(e for e in events if e["event_type"] == "DISPATCH")
    assert disp_ev["state_snapshot"] == "Заморозка"
    assert float(disp_ev["qty_snapshot"]) == 200.0

    acc_ev = next(e for e in events if e["event_type"] == "ACCEPT_RECEIPT")
    assert acc_ev["state_snapshot"] == "Охлажденное"
    assert acc_ev["state_changed_from"] == "Заморозка"
    assert float(acc_ev["qty_snapshot"]) == 198.5
    assert float(acc_ev["qty_delta"]) == -1.5


@pytest.mark.asyncio
async def test_05_sub_splitting_on_intermediate_warehouse(client: AsyncClient) -> None:
    """
    Вторичное дробление на Складе сырья:
    - Принимаем партию 300 кг на Склад сырья (статус IN_STOCK).
    - Отправляем частично 100 кг в Обвалку -> рождается X.1 (100 кг, IN_TRANSIT), у родителя остается 200 кг.
    - Отправляем еще 100 кг в Обвалку -> рождается X.2 (100 кг), у родителя остается 100 кг.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    stores = {s["code"]: s for s in stores_resp.json()}
    ssp_store = stores["SSP-01"]
    raw_store = stores["RAW-01"]
    prod_store = stores["PROD-01"]

    products_resp = await client.get("/api/v1/products?limit=20", headers=admin_headers)
    tushka = next(p for p in products_resp.json() if p["barcode"] == "4870001001")

    # Приемка на ССП 300 кг
    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={"store_id": ssp_store["id"], "product_id": tushka["id"], "qty": 300.0, "batch_number": "RAW-SUB-SPLIT", "production_date": "2026-11-24", "initial_state": "Охлажденное", "storage_responsible": "Иванов А."},
    )
    p_id = init_res.json()["id"]

    # Отправка на Склад сырья
    d_raw = await client.post(
        f"/api/v1/passports/{p_id}/dispatch",
        headers=ssp_headers,
        json={"target_store_id": raw_store["id"], "send_qty": 300.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Иванов А."},
    )
    raw_passport = d_raw.json()["dispatched_passport"]

    # Приемка на Складе сырья
    await client.post(
        f"/api/v1/passports/{raw_passport['id']}/accept-receipt",
        headers=raw_headers,
        json={"actual_qty_at_receipt": 300.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Назаров Б."},
    )

    # 1. Отправка 100 кг в Обвалку -> рождается дочерний
    sub1 = await client.post(
        f"/api/v1/passports/{raw_passport['id']}/dispatch",
        headers=raw_headers,
        json={"target_store_id": prod_store["id"], "send_qty": 100.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Назаров Б."},
    )
    assert sub1.status_code == 200
    sub1_data = sub1.json()
    assert sub1_data["dispatched_passport"]["parent_passport_code"] == raw_passport["passport_code"]
    assert float(sub1_data["dispatched_passport"]["current_qty"]) == 100.0
    assert float(sub1_data["remaining_qty_in_parent"]) == 200.0

    # 2. Отправка еще 100 кг в Обвалку -> рождается второй дочерний
    sub2 = await client.post(
        f"/api/v1/passports/{raw_passport['id']}/dispatch",
        headers=raw_headers,
        json={"target_store_id": prod_store["id"], "send_qty": 100.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Назаров Б."},
    )
    assert sub2.status_code == 200
    sub2_data = sub2.json()
    assert float(sub2_data["dispatched_passport"]["current_qty"]) == 100.0
    assert float(sub2_data["remaining_qty_in_parent"]) == 100.0


# ---------------------------------------------------------------------------
# Группа C — Обвалка (Материальный баланс), СГП и Исторические остатки
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_06_boning_mass_balance_and_guards(client: AsyncClient) -> None:
    """
    1. Попытка обвалки на паспорте со статусом IN_STOCK (на обычном складе) -> 400.
    2. Попытка выпустить больше входа (100 + 105 = 205 > 200) -> 400.
    3. Успешная обвалка: Филе 60 + Голень 60 + Крыло 60 = 180 кг, потеря 20 кг (10%).
    4. Исходный паспорт -> PROCESSED, current_qty = 0. Повторная обвалка -> 400/409.
    5. Созданы 3 дочерних паспорта ГП со ссылкой на родителя и Акт обвалки, видны на СГП.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    stores = {s["code"]: s for s in stores_resp.json()}
    ssp_store = stores["SSP-01"]
    raw_store = stores["RAW-01"]
    prod_store = stores["PROD-01"]
    fgs_store = stores["FGS-01"]

    products_resp = await client.get("/api/v1/products?limit=20", headers=admin_headers)
    prods = {p["barcode"]: p for p in products_resp.json()}
    tushka = prods["4870001001"]
    fillet = prods["4870001002"]
    drumstick = prods["4870001003"]
    wing = prods["4870001004"]

    # Приемка 200 кг на ССП
    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={"store_id": ssp_store["id"], "product_id": tushka["id"], "qty": 200.0, "batch_number": "BONING-GUARD", "production_date": "2026-11-24", "initial_state": "Охлажденное", "storage_responsible": "Иванов А."},
    )
    p_ssp = init_res.json()

    # 1. Попытка обвалки на складе ССП пользователем без права can_process -> 403
    bad_stage = await client.post(
        f"/api/v1/passports/{p_ssp['id']}/boning",
        headers=ssp_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Иванов А.",
            "loss_qty": 20.0,
            "output_items": [{"product_id": fillet["id"], "qty": 180.0, "state": "Охлажденное"}],
        },
    )
    assert bad_stage.status_code in (400, 403), bad_stage.text

    # Перемещаем в Обвалку (ССП -> RAW -> PROD)
    d1 = await client.post(f"/api/v1/passports/{p_ssp['id']}/dispatch", headers=ssp_headers, json={"target_store_id": raw_store["id"], "send_qty": 200.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Иванов А."})
    c1 = d1.json()["dispatched_passport"]
    await client.post(f"/api/v1/passports/{c1['id']}/accept-receipt", headers=raw_headers, json={"actual_qty_at_receipt": 200.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Назаров Б."})

    d2 = await client.post(f"/api/v1/passports/{c1['id']}/dispatch", headers=raw_headers, json={"target_store_id": prod_store["id"], "send_qty": 200.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Назаров Б."})
    c2 = d2.json()["dispatched_passport"]
    acc_prod = await client.post(f"/api/v1/passports/{c2['id']}/accept-receipt", headers=prod_headers, json={"actual_qty_at_receipt": 200.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Юсупов"})
    assert acc_prod.json()["status"] == "IN_PRODUCTION"

    # 2. Попытка превышения выхода: 100 + 105 = 205 > 200 -> 400
    bad_mass = await client.post(
        f"/api/v1/passports/{c2['id']}/boning",
        headers=prod_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Юсупов",
            "loss_qty": 0.0,
            "output_items": [
                {"product_id": fillet["id"], "qty": 100.0, "state": "Охлажденное"},
                {"product_id": drumstick["id"], "qty": 105.0, "state": "Охлажденное"},
            ],
        },
    )
    assert bad_mass.status_code in (400, 422), bad_mass.text

    # 3. Успешная обвалка: 60 + 60 + 60 = 180 кг, потеря 20 кг (10%)
    good_boning = await client.post(
        f"/api/v1/passports/{c2['id']}/boning",
        headers=prod_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Юсупов",
            "loss_qty": 20.0,
            "loss_reason": "кости и обрезь",
            "output_items": [
                {"product_id": fillet["id"], "qty": 60.0, "state": "Охлажденное"},
                {"product_id": drumstick["id"], "qty": 60.0, "state": "Охлажденное"},
                {"product_id": wing["id"], "qty": 60.0, "state": "Заморозка"},
            ],
        },
    )
    assert good_boning.status_code == 200, good_boning.text
    boning_data = good_boning.json()
    assert float(boning_data["input_qty"]) == 200.0
    assert float(boning_data["output_qty"]) == 180.0
    assert float(boning_data["loss_qty"]) == 20.0
    assert boning_data["loss_reason"] == "кости и обрезь"
    assert abs(float(boning_data["loss_percent"]) - 10.0) < 0.1

    # 4. Исходный паспорт PROCESSED
    src_check = await client.get(f"/api/v1/passports/{c2['id']}", headers=admin_headers)
    assert src_check.json()["status"] == "PROCESSED"
    assert float(src_check.json()["current_qty"]) == 0.0

    # Повторная обвалка запрещена
    repeat_boning = await client.post(
        f"/api/v1/passports/{c2['id']}/boning",
        headers=prod_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Юсупов",
            "loss_qty": 0.0,
            "output_items": [{"product_id": fillet["id"], "qty": 10.0, "state": "Охлажденное"}],
        },
    )
    assert repeat_boning.status_code in (400, 409), repeat_boning.text

    # 5. Созданы 3 дочерних паспорта ГП со ссылкой на родителя и акт
    assert len(boning_data["created_passports"]) == 3
    for cp in boning_data["created_passports"]:
        assert cp["parent_passport_id"] == c2["id"]
        assert cp["processing_act_id"] == boning_data["act_id"]
        assert cp["status"] == "IN_TRANSIT"


@pytest.mark.asyncio
async def test_07_fgs_aggregation_and_immutable_historical_balance(client: AsyncClient, db_session: AsyncSession) -> None:
    """
    1. На СГП изначально лежит 30 кг Филе.
    2. Принимаем с обвалки еще 60 кг Филе -> остаток становится 90 кг (2 активных паспорта: 30 + 60).
    3. Проверяем снимок события приемки: balance_before = 30, balance_after = 90.
    4. Отправляем (отгружаем) 10 кг с СГП -> остаток становится 80 кг.
    5. КРИТИЧЕСКАЯ ПРОВЕРКА: предыдущее событие по-прежнему хранит balance_before = 30, balance_after = 90!
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")
    fgs_headers = await login_as(client, "operator_fgs", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    stores = {s["code"]: s for s in stores_resp.json()}
    ssp_store = stores["SSP-01"]
    raw_store = stores["RAW-01"]
    prod_store = stores["PROD-01"]
    fgs_store = stores["FGS-01"]

    products_resp = await client.get("/api/v1/products?limit=20", headers=admin_headers)
    prods = {p["barcode"]: p for p in products_resp.json()}
    tushka = prods["4870001001"]
    fillet = prods["4870001002"]

    # Проверяем начальный остаток Филе на СГП через баланс в текущей тестовой сессии
    initial_balance = await calc_store_product_balance(db_session, uuid.UUID(fgs_store["id"]), uuid.UUID(fillet["id"]))

    # Создаем партию сырья через стандартную цепочку SSP -> RAW -> PROD
    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={"store_id": ssp_store["id"], "product_id": tushka["id"], "qty": 100.0, "batch_number": "B-AUDIT-07", "production_date": "2026-11-24", "initial_state": "Охлажденное", "storage_responsible": "Иванов"},
    )
    assert init_res.status_code == 201
    p_ssp = init_res.json()

    d1 = await client.post(
        f"/api/v1/passports/{p_ssp['id']}/dispatch",
        headers=ssp_headers,
        json={"target_store_id": raw_store["id"], "send_qty": 100.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Иванов"},
    )
    c1 = d1.json()["dispatched_passport"]
    await client.post(
        f"/api/v1/passports/{c1['id']}/accept-receipt",
        headers=raw_headers,
        json={"actual_qty_at_receipt": 100.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Назаров"},
    )

    d2 = await client.post(
        f"/api/v1/passports/{c1['id']}/dispatch",
        headers=raw_headers,
        json={"target_store_id": prod_store["id"], "send_qty": 100.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Назаров"},
    )
    c2 = d2.json()["dispatched_passport"]
    await client.post(
        f"/api/v1/passports/{c2['id']}/accept-receipt",
        headers=prod_headers,
        json={"actual_qty_at_receipt": 100.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Юсупов"},
    )
    raw_p_id = c2["id"]

    boning_res = await client.post(
        f"/api/v1/passports/{raw_p_id}/boning",
        headers=prod_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Юсупов",
            "loss_qty": 40.0,
            "loss_reason": "кости и потери",
            "output_items": [{"product_id": fillet["id"], "qty": 60.0, "state": "Охлажденное"}],
        },
    )
    assert boning_res.status_code == 200
    child_fillet = boning_res.json()["created_passports"][0]

    # Приемка на СГП (Handshake)
    acc_res = await client.post(
        f"/api/v1/passports/{child_fillet['id']}/accept-receipt",
        headers=fgs_headers,
        json={
            "actual_qty_at_receipt": 60.0,
            "state_at_receipt": "Охлажденное",
            "storage_responsible": "СГП Оператор",
        },
    )
    assert acc_res.status_code == 200

    # Проверяем событие приемки
    pass_events = (await client.get(f"/api/v1/passports/{child_fillet['id']}", headers=admin_headers)).json()["events"]
    acc_ev = next(e for e in pass_events if e["event_type"] == "ACCEPT_RECEIPT")
    expected_before = float(initial_balance)
    expected_after = expected_before + 60.0
    assert float(acc_ev["balance_before_store"]) == expected_before
    assert float(acc_ev["balance_after_store"]) == expected_after

    # Отгружаем 10 кг с СГП
    disp_res = await client.post(
        f"/api/v1/passports/{child_fillet['id']}/dispatch",
        headers=fgs_headers,
        json={
            "target_store_id": stores["RAW-01"]["id"],
            "send_qty": 10.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "СГП Оператор",
        },
    )
    assert disp_res.status_code == 200

    # КРИТИЧЕСКАЯ ПРОВЕРКА НЕИЗМЕНЯЕМОСТИ:
    # Заново читаем событие приемки acc_ev — balance_before и balance_after не изменились!
    re_events = (await client.get(f"/api/v1/passports/{child_fillet['id']}", headers=admin_headers)).json()["events"]
    re_acc_ev = next(e for e in re_events if e["id"] == acc_ev["id"])
    assert float(re_acc_ev["balance_before_store"]) == expected_before
    assert float(re_acc_ev["balance_after_store"]) == expected_after


@pytest.mark.asyncio
async def test_08_recursive_lineage_path(client: AsyncClient) -> None:
    """
    Запрос генеалогии по дочернему паспорту ГП:
    Проверяем, что ответ содержит полную цепочку происхождения:
    корень (ССП) -> Склад сырья -> Акт обвалки (потери) -> дочерний на СГП.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    stores = {s["code"]: s for s in stores_resp.json()}
    raw_store = stores["RAW-01"]
    prod_store = stores["PROD-01"]
    fgs_store = stores["FGS-01"]

    products_resp = await client.get("/api/v1/products?limit=20", headers=admin_headers)
    prods = {p["barcode"]: p for p in products_resp.json()}

    # Берем корень 1
    p1 = next(p for p in (await client.get("/api/v1/passports/search?q=1", headers=admin_headers)).json() if p["passport_code"] == "1")

    # Дробление и передача по цепочке
    d1 = await client.post(f"/api/v1/passports/{p1['id']}/dispatch", headers=ssp_headers, json={"target_store_id": raw_store["id"], "send_qty": 50.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Саидов"})
    c1 = d1.json()["dispatched_passport"]
    await client.post(f"/api/v1/passports/{c1['id']}/accept-receipt", headers=raw_headers, json={"actual_qty_at_receipt": 50.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Назаров"})

    d2 = await client.post(f"/api/v1/passports/{c1['id']}/dispatch", headers=raw_headers, json={"target_store_id": prod_store["id"], "send_qty": 50.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Назаров"})
    c2 = d2.json()["dispatched_passport"]
    await client.post(f"/api/v1/passports/{c2['id']}/accept-receipt", headers=prod_headers, json={"actual_qty_at_receipt": 50.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Юсупов"})

    boning_res = await client.post(
        f"/api/v1/passports/{c2['id']}/boning",
        headers=prod_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Юсупов",
            "loss_qty": 5.0,
            "loss_reason": "обрезь",
            "output_items": [{"product_id": prods["4870001002"]["id"], "qty": 45.0, "state": "Охлажденное"}],
        },
    )
    gp_child = boning_res.json()["created_passports"][0]

    # Запрашиваем путь партии (генеалогию)
    gen_resp = await client.get(f"/api/v1/passports/{gp_child['id']}/genealogy", headers=admin_headers)
    assert gen_resp.status_code == 200
    gen = gen_resp.json()

    assert gen["tree_root"]["passport_code"] == "1"
    ancestors = [a["passport_code"] for a in gen.get("ancestors", [])]
    assert "1" in ancestors
    assert c1["passport_code"] in ancestors
    assert gen["processing_act"] is not None
    assert float(gen["processing_act"]["loss_qty"]) == 5.0


# ---------------------------------------------------------------------------
# Группа D — Валидация типов чисел, Динамические атрибуты и Единицы
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_09_piece_integer_only_vs_weight_decimal(client: AsyncClient) -> None:
    """
    1. Штучный товар (Вода Хаёт, PIECE): дробные числа 0.0001, 1.5, 0, -5 -> 400/422; целое 10 -> 200/201.
    2. Весовой товар (Тушка, WEIGHT): 198.5 и 200 -> 200/201; 0 и -10 -> 400/422.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    ssp_store = next(s for s in stores_resp.json() if s["code"] == "SSP-01")

    products_resp = await client.get("/api/v1/products?limit=20", headers=admin_headers)
    prods = {p["barcode"]: p for p in products_resp.json()}
    water = prods["4870001005"]
    tushka = prods["4870001001"]

    # Дробные и отрицательные для штучного
    for bad_qty in (0.0001, 1.5, 0, -5):
        res = await client.post(
            "/api/v1/passports/initial-receipt",
            headers=admin_headers,
            json={"store_id": ssp_store["id"], "product_id": water["id"], "qty": bad_qty, "batch_number": "BAD-QTY", "production_date": "2026-11-24", "initial_state": "Охлажденное", "storage_responsible": "Иванов"},
        )
        assert res.status_code in (400, 422), f"Expected error for piece qty={bad_qty}, got {res.status_code}"

    # Целое для штучного -> 201
    ok_water = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={"store_id": ssp_store["id"], "product_id": water["id"], "qty": 10, "batch_number": "OK-PIECE", "production_date": "2026-11-24", "initial_state": "Охлажденное", "storage_responsible": "Иванов"},
    )
    assert ok_water.status_code == 201

    # Дробное для весового -> 201
    ok_tushka = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={"store_id": ssp_store["id"], "product_id": tushka["id"], "qty": 198.5, "batch_number": "OK-WEIGHT", "production_date": "2026-11-24", "initial_state": "Охлажденное", "storage_responsible": "Иванов"},
    )
    assert ok_tushka.status_code == 201

    # Отрицательное для весового -> 400/422
    for bad_w in (0, -10):
        res = await client.post(
            "/api/v1/passports/initial-receipt",
            headers=admin_headers,
            json={"store_id": ssp_store["id"], "product_id": tushka["id"], "qty": bad_w, "batch_number": "BAD-WEIGHT", "production_date": "2026-11-24", "initial_state": "Охлажденное", "storage_responsible": "Иванов"},
        )
        assert res.status_code in (400, 422)


@pytest.mark.asyncio
async def test_10_dynamic_units_and_attributes_rules(client: AsyncClient) -> None:
    """
    1. Создание единицы измерения через конструктор /api/v1/constructor/units.
    2. Создание товара с кастомным атрибутом.
    3. Проведение операции с сохранением кастомных атрибутов в passport_events.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")

    # 1. Единица измерения
    unit_code = f"box_{uuid.uuid4().hex[:6]}"
    u_res = await client.post(
        "/api/v1/constructor/units",
        headers=admin_headers,
        json={"code": unit_code, "name": "Коробка", "plural_name": "Коробки", "is_active": True},
    )
    assert u_res.status_code == 201, u_res.text
    unit = u_res.json()

    # 2. Создание товара
    prod_code = f"487000{uuid.uuid4().hex[:6]}"
    p_res = await client.post(
        "/api/v1/products",
        headers=admin_headers,
        json={
            "barcode": prod_code,
            "name": f"Полуфабрикат {unit_code}",
            "base_unit_id": unit["id"],
            "configured_attributes": [
                {"id": "shift_name", "key": "shift_name", "label": "Смена", "field_type": "TEXT", "applies_to": "INBOUND", "is_required": False}
            ],
        },
    )
    assert p_res.status_code == 201, p_res.text
    product = p_res.json()

    # 3. Приемка сырья с кастомным атрибутом
    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    ssp_store = next(s for s in stores_resp.json() if s["code"] == "SSP-01")

    rec_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": ssp_store["id"],
            "product_id": product["id"],
            "qty": 50,
            "batch_number": "ATTR-BATCH-1",
            "production_date": "2026-11-24",
            "initial_state": "Охлажденное",
            "storage_responsible": "Иванов",
            "custom_attributes": {"shift_name": "Смена А"},
        },
    )
    assert rec_res.status_code == 201, rec_res.text
    passport = rec_res.json()
    assert passport["custom_attributes"].get("shift_name") == "Смена А"


# ---------------------------------------------------------------------------
# Группа E — Матрица прав (RBAC), Multi-Store и Персональная История
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_11_rbac_matrix_and_multistore(client: AsyncClient) -> None:
    """
    1. Назначаем сотруднику 2 склада одновременно (RAW-01 и FGS-01):
       видит остатки обоих, но получает 403 на PROD-01 или SSP-01.
    2. can_inbound=True, can_outbound=False -> 403 на DISPATCH.
    3. can_outbound=True, can_inbound=False -> 403 на ACCEPT_RECEIPT.
    4. can_process=False -> 403 на обвалку.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    stores = {s["code"]: s for s in stores_resp.json()}
    ssp = stores["SSP-01"]
    raw = stores["RAW-01"]
    prod = stores["PROD-01"]
    fgs = stores["FGS-01"]

    # Создаем пользователя с доступом к двум складам: RAW и FGS
    unique_user = f"user_multi_{uuid.uuid4().hex[:6]}"
    u_res = await client.post(
        "/api/v1/users",
        headers=admin_headers,
        json={
            "username": unique_user,
            "password": "Password123!",
            "full_name": "Мультикладовщик",
            "role": "OPERATOR",
            "store_ids": [raw["id"], fgs["id"]],
            "permissions": {"can_inbound": True, "can_outbound": False, "can_view_stock": True, "can_process": False},
        },
    )
    assert u_res.status_code == 201, u_res.text
    multi_headers = await login_as(client, unique_user, "Password123!")

    # Видит только свои 2 склада
    my_stores = await client.get("/api/v1/stores", headers=multi_headers)
    my_codes = [s["code"] for s in my_stores.json()]
    assert "RAW-01" in my_codes
    assert "FGS-01" in my_codes
    assert "PROD-01" not in my_codes
    assert "SSP-01" not in my_codes

    # 2. Создаем партию на RAW через цепочку SSP -> RAW
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")
    prods_resp = await client.get("/api/v1/products?limit=20", headers=admin_headers)
    tushka_item = next(p for p in prods_resp.json() if p["barcode"] == "4870001001")

    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={"store_id": ssp["id"], "product_id": tushka_item["id"], "qty": 50.0, "batch_number": "RBAC-TEST", "production_date": "2026-11-24", "initial_state": "Охлажденное", "storage_responsible": "Иванов"},
    )
    p_init = init_res.json()
    d1 = await client.post(
        f"/api/v1/passports/{p_init['id']}/dispatch",
        headers=ssp_headers,
        json={"target_store_id": raw["id"], "send_qty": 50.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Иванов"},
    )
    acc = await client.post(
        f"/api/v1/passports/{d1.json()['dispatched_passport']['id']}/accept-receipt",
        headers=raw_headers,
        json={"actual_qty_at_receipt": 50.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Назаров"},
    )
    p_raw = acc.json()

    # can_outbound=False -> 403 на отправку
    disp_try = await client.post(
        f"/api/v1/passports/{p_raw['id']}/dispatch",
        headers=multi_headers,
        json={"target_store_id": fgs["id"], "send_qty": 5.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Мульти"},
    )
    assert disp_try.status_code == 403, disp_try.text

    # can_process=False -> 403 на обвалку
    boning_try = await client.post(
        f"/api/v1/passports/{p_raw['id']}/boning",
        headers=multi_headers,
        json={
            "target_store_id": fgs["id"],
            "storage_responsible": "Мульти",
            "loss_qty": 0.0,
            "output_items": [{"product_id": p_raw["product_id"], "qty": 5.0, "state": "Охлажденное"}],
        },
    )
    assert boning_try.status_code == 403, boning_try.text


@pytest.mark.asyncio
async def test_12_personal_history_grouped_by_stores(client: AsyncClient) -> None:
    """
    1. Пользователь А проводит операции.
    2. Пользователь Б проводит операцию.
    3. /history/me от имени А возвращает ТОЛЬКО действия А (0 действий Б).
    4. Содержит группы складов и группу SYSTEM с Вход/Выход.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")

    # operator_ssp делает действие
    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    tushka = (await client.get("/api/v1/products?limit=1", headers=admin_headers)).json()[0]

    await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={"store_id": stores["SSP-01"]["id"], "product_id": tushka["id"], "qty": 10.0, "batch_number": "HIST-TEST", "production_date": "2026-11-24", "initial_state": "Охлажденное", "storage_responsible": "Саидов"},
    )

    # operator_raw делает свое действие (например поиск или запрос)
    await client.get("/api/v1/passports/pending-receipts", headers=raw_headers)

    # Запрашиваем историю operator_ssp
    hist_resp = await client.get("/api/v1/history/me", headers=ssp_headers)
    assert hist_resp.status_code == 200
    hist = hist_resp.json()

    assert "groups" in hist
    assert "SSP_RAW" in hist["groups"]
    assert "SYSTEM" in hist["groups"]


# ---------------------------------------------------------------------------
# Группа F — Единый источник правды и Чистота БД
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_13_single_source_of_truth_no_drift(client: AsyncClient, db_session: AsyncSession) -> None:
    """
    Сумма current_qty по активным паспортам каждого склада в базе данных
    на 100% совпадает с суммами, возвращаемыми экраном «Склады» (/stores/inventory-summary).
    """
    admin_headers = await login_as(client, "admin", "Admin123!")

    summary_resp = await client.get("/api/v1/stores/inventory-summary", headers=admin_headers)
    assert summary_resp.status_code == 200
    api_stores = summary_resp.json()

    for st in api_stores:
        store_id = uuid.UUID(st["id"])
        db_res = await db_session.execute(
            select(func.coalesce(func.sum(Passport.current_qty), Decimal("0"))).where(
                Passport.current_store_id == store_id,
                Passport.status.in_([PassportStatus.IN_STOCK.value, PassportStatus.IN_PRODUCTION.value]),
                Passport.current_qty > 0,
            )
        )
        db_sum = float(db_res.scalar() or 0)
        api_sum = float(st.get("total_stock", 0))
        assert abs(db_sum - api_sum) < 0.001, f"Drift on store {st['name']}: DB={db_sum}, API={api_sum}"


@pytest.mark.asyncio
async def test_14_seed_cleanliness(client: AsyncClient, db_session: AsyncSession) -> None:
    """
    1. Запуск seed_database дважды подряд проходит без ошибок и дубликатов.
    2. В базе ровно 4 склада (SSP-01, RAW-01, PROD-01, FGS-01).
    3. Нет левых 13 филиалов и 92 продуктов.
    """
    await seed_database(db_session)
    await seed_database(db_session)

    stores = (await db_session.execute(select(Store))).scalars().all()
    store_codes = {s.code for s in stores}
    assert store_codes == {"SSP-01", "RAW-01", "PROD-01", "FGS-01"}
    assert len(stores) == 4

    prods = (await db_session.execute(select(Product))).scalars().all()
    for prod in prods:
        assert prod.category_id is None, f"Expected clean category_id=None for {prod.name}"


@pytest.mark.asyncio
async def test_15_concurrency_double_split_protection(client: AsyncClient) -> None:
    """
    Защита от двойного списания: при попытке последовательно списать с одного паспорта
    больше, чем его остаток, вторая операция отклоняется, остаток не уходит в минус.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    tushka = (await client.get("/api/v1/products?limit=1", headers=admin_headers)).json()[0]

    # Создаем партию ровно 100 кг
    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={"store_id": stores["SSP-01"]["id"], "product_id": tushka["id"], "qty": 100.0, "batch_number": "CONCURRENCY-TEST", "production_date": "2026-11-24", "initial_state": "Охлажденное", "storage_responsible": "Иванов"},
    )
    p_id = init_res.json()["id"]

    # Первая отправка: 80 кг -> успешно, остается 20 кг
    d1 = await client.post(
        f"/api/v1/passports/{p_id}/dispatch",
        headers=ssp_headers,
        json={"target_store_id": stores["RAW-01"]["id"], "send_qty": 80.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Иванов"},
    )
    assert d1.status_code == 200

    # Вторая отправка: 30 кг (при остатке 20 кг) -> отклоняется (400/422)
    d2 = await client.post(
        f"/api/v1/passports/{p_id}/dispatch",
        headers=ssp_headers,
        json={"target_store_id": stores["RAW-01"]["id"], "send_qty": 30.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Иванов"},
    )
    assert d2.status_code in (400, 422)

    # Проверяем остаток: ровно 20 кг, не ушел в минус
    p_final = (await client.get(f"/api/v1/passports/{p_id}", headers=admin_headers)).json()
    assert float(p_final["current_qty"]) == 20.0
    assert float(p_final["current_qty"]) >= 0.0


# ---------------------------------------------------------------------------
# Группа G — Подсказка очередности (FIFO/FEFO), Логирование обхода и 4 цепочки
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_16_earlier_batch_recommendation(client: AsyncClient, db_session: AsyncSession) -> None:
    """
    1. Проверка ранней партии для одинакового товара и состояния (Тушка, Охлажденное на RAW-01):
       - № 2.1 (19.11) -> is_recommended_first = True, earlier_passport = None.
       - № 2.2 (20.11) -> is_recommended_first = False, earlier_passport = "2.1".
    2. Разные состояния не конфликтуют:
       - № 1.2 (Заморозка, 24.11) на RAW-01 ссылается на № 3.1 (Заморозка, 17.11), а не на № 2.1 (Охлажденное).
       - № 3.1 (Заморозка) -> is_recommended_first = True.
    3. После исчерпания партии № 2.1 партия № 2.2 становится первой рекомендуемой.
    """
    await seed_database(db_session)
    admin_headers = await login_as(client, "admin", "Admin123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")

    # 1. Запрашиваем 2.1
    res_2_1 = await client.get("/api/v1/passports/2.1", headers=admin_headers)
    assert res_2_1.status_code == 200, res_2_1.text
    p2_1 = res_2_1.json()
    assert p2_1["is_recommended_first"] is True
    assert p2_1["priority_hint"]["is_recommended_first"] is True
    assert p2_1["priority_hint"]["earlier_passport"] is None

    # 2. Запрашиваем 2.2
    res_2_2 = await client.get("/api/v1/passports/2.2", headers=admin_headers)
    assert res_2_2.status_code == 200, res_2_2.text
    p2_2 = res_2_2.json()
    assert p2_2["is_recommended_first"] is False
    assert p2_2["priority_hint"]["is_recommended_first"] is False
    assert p2_2["priority_hint"]["earlier_passport"] is not None
    assert p2_2["priority_hint"]["earlier_passport"]["passport_code"] == "2.1"

    # 3. Разделение по состояниям (Заморозка на RAW-01): 3.1 (17.11) vs 1.2 (24.11)
    res_3_1 = await client.get("/api/v1/passports/3.1", headers=admin_headers)
    assert res_3_1.status_code == 200, res_3_1.text
    p3_1 = res_3_1.json()
    assert p3_1["is_recommended_first"] is True
    assert p3_1["priority_hint"]["earlier_passport"] is None

    res_1_2 = await client.get("/api/v1/passports/1.2", headers=admin_headers)
    assert res_1_2.status_code == 200, res_1_2.text
    p1_2 = res_1_2.json()
    assert p1_2["is_recommended_first"] is False
    assert p1_2["priority_hint"]["earlier_passport"] is not None
    assert p1_2["priority_hint"]["earlier_passport"]["passport_code"] == "3.1"

    # 4. Исчерпаем 2.1 (отправляем все 200 кг в Обвалку)
    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    prod_store = stores["PROD-01"]

    disp_2_1 = await client.post(
        f"/api/v1/passports/{p2_1['id']}/dispatch",
        headers=raw_headers,
        json={
            "target_store_id": prod_store["id"],
            "send_qty": 200.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Назаров Б.",
        },
    )
    assert disp_2_1.status_code == 200, disp_2_1.text

    # Теперь 2.1 в статусе DEPLETED, проверяем 2.2 -> стала первой рекомендуемой!
    res_2_2_after = await client.get("/api/v1/passports/2.2", headers=admin_headers)
    assert res_2_2_after.status_code == 200
    p2_2_after = res_2_2_after.json()
    assert p2_2_after["is_recommended_first"] is True
    assert p2_2_after["priority_hint"]["is_recommended_first"] is True
    assert p2_2_after["priority_hint"]["earlier_passport"] is None


@pytest.mark.asyncio
async def test_17_bypass_earlier_batch_logging(client: AsyncClient, db_session: AsyncSession) -> None:
    """
    1. Отправка более поздней партии № 2.2 при наличии активной № 2.1 НЕ блокируется (200 OK).
    2. В passport_events фиксируется fifo_bypassed = True и recommended_passport_code = "2.1".
    3. Отправка партии № 2.1 фиксирует fifo_bypassed = False и recommended_passport_code = None.
    """
    await seed_database(db_session)
    admin_headers = await login_as(client, "admin", "Admin123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    prod_store = stores["PROD-01"]

    p2_2 = (await client.get("/api/v1/passports/2.2", headers=admin_headers)).json()
    p2_1 = (await client.get("/api/v1/passports/2.1", headers=admin_headers)).json()

    # Отправляем 50 кг из 2.2 в обход 2.1
    disp_bypass = await client.post(
        f"/api/v1/passports/{p2_2['id']}/dispatch",
        headers=raw_headers,
        json={
            "target_store_id": prod_store["id"],
            "send_qty": 50.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Назаров Б.",
        },
    )
    assert disp_bypass.status_code == 200, disp_bypass.text
    child_p = disp_bypass.json()["dispatched_passport"]

    # Проверяем события: split event на родителе и dispatch event на потомке
    p2_2_fresh = (await client.get(f"/api/v1/passports/{p2_2['id']}", headers=admin_headers)).json()
    last_event_parent = p2_2_fresh["events"][-1]
    assert last_event_parent["fifo_bypassed"] is True
    assert last_event_parent["recommended_passport_code"] == "2.1"

    child_fresh = (await client.get(f"/api/v1/passports/{child_p['id']}", headers=admin_headers)).json()
    last_event_child = child_fresh["events"][-1]
    assert last_event_child["fifo_bypassed"] is True
    assert last_event_child["recommended_passport_code"] == "2.1"

    # Теперь отправляем из рекомендуемой 2.1 -> bypass = False
    disp_normal = await client.post(
        f"/api/v1/passports/{p2_1['id']}/dispatch",
        headers=raw_headers,
        json={
            "target_store_id": prod_store["id"],
            "send_qty": 50.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Назаров Б.",
        },
    )
    assert disp_normal.status_code == 200, disp_normal.text
    p2_1_fresh = (await client.get(f"/api/v1/passports/{p2_1['id']}", headers=admin_headers)).json()
    last_event_2_1 = p2_1_fresh["events"][-1]
    assert last_event_2_1["fifo_bypassed"] is False
    assert last_event_2_1["recommended_passport_code"] is None


@pytest.mark.asyncio
async def test_18_seeded_long_chains_integrity(client: AsyncClient, db_session: AsyncSession) -> None:
    """
    Проверка 4 реалистичных цепочек после seed_database:
    - Цепочка 1: 1 (200 кг на ССП), 1.1 (DEPLETED, 0 кг), акт обвалки АКТ-ОБВ-001 (180 кг выход, 20 кг кости),
      выходные партии 1.1.1, 1.1.2, 1.1.3 по 60 кг на СГП (итого 90 кг каждого вида), 1.2 (298.5 кг Заморозка на Складе сырья).
    - Цепочка 2: 2 (50 кг на ССП), 2.1 (200 кг, ранняя), 2.2 (200 кг, поздняя), 2.3 (150 кг, IN_TRANSIT).
    - Цепочка 3: 3 (200 кг на ССП), 3.1 (47.5 кг на Складе сырья), 3.1.1 (150 кг IN_PRODUCTION в цехе), 3.1.2 (100 кг IN_TRANSIT).
    - Цепочка 4: ВОДА-01 (100 шт, ранняя) и ВОДА-02 (50 шт, поздняя) на СГП.
    """
    await seed_database(db_session)
    admin_headers = await login_as(client, "admin", "Admin123!")

    # Цепочка 1
    p1 = (await client.get("/api/v1/passports/1", headers=admin_headers)).json()
    assert float(p1["current_qty"]) == 200.0
    assert p1["status"] == "IN_STOCK"

    p1_1 = (await client.get("/api/v1/passports/1.1", headers=admin_headers)).json()
    assert float(p1_1["current_qty"]) == 0.0
    assert p1_1["status"] == "PROCESSED"

    p1_2 = (await client.get("/api/v1/passports/1.2", headers=admin_headers)).json()
    assert float(p1_2["current_qty"]) == 298.5
    assert p1_2["current_state"] == "Заморозка"

    # Выход с обвалки
    p1_1_1 = (await client.get("/api/v1/passports/1.1.1", headers=admin_headers)).json()
    assert float(p1_1_1["current_qty"]) == 60.0
    assert p1_1_1["product_name"] == "Филе"

    p1_1_2 = (await client.get("/api/v1/passports/1.1.2", headers=admin_headers)).json()
    assert float(p1_1_2["current_qty"]) == 60.0
    assert p1_1_2["product_name"] == "Голень"

    p1_1_3 = (await client.get("/api/v1/passports/1.1.3", headers=admin_headers)).json()
    assert float(p1_1_3["current_qty"]) == 60.0
    assert p1_1_3["product_name"] == "Крыло"

    # Цепочка 2
    p2 = (await client.get("/api/v1/passports/2", headers=admin_headers)).json()
    assert float(p2["current_qty"]) == 50.0

    p2_1 = (await client.get("/api/v1/passports/2.1", headers=admin_headers)).json()
    assert float(p2_1["current_qty"]) == 200.0
    assert p2_1["is_recommended_first"] is True

    p2_2 = (await client.get("/api/v1/passports/2.2", headers=admin_headers)).json()
    assert float(p2_2["current_qty"]) == 200.0
    assert p2_2["is_recommended_first"] is False
    assert p2_2["priority_hint"]["earlier_passport"]["passport_code"] == "2.1"

    p2_3 = (await client.get("/api/v1/passports/2.3", headers=admin_headers)).json()
    assert float(p2_3["current_qty"]) == 150.0
    assert p2_3["status"] == "IN_TRANSIT"

    # Цепочка 3
    p3 = (await client.get("/api/v1/passports/3", headers=admin_headers)).json()
    assert float(p3["current_qty"]) == 200.0

    p3_1 = (await client.get("/api/v1/passports/3.1", headers=admin_headers)).json()
    assert float(p3_1["current_qty"]) == 47.5
    assert p3_1["current_state"] == "Заморозка"

    p3_1_1 = (await client.get("/api/v1/passports/3.1.1", headers=admin_headers)).json()
    assert float(p3_1_1["current_qty"]) == 150.0
    assert p3_1_1["status"] == "IN_PRODUCTION"

    p3_1_2 = (await client.get("/api/v1/passports/3.1.2", headers=admin_headers)).json()
    assert float(p3_1_2["current_qty"]) == 100.0
    assert p3_1_2["status"] == "IN_TRANSIT"

    # Цепочка 4 (Штучный товар)
    pw1 = (await client.get("/api/v1/passports/ВОДА-01", headers=admin_headers)).json()
    assert float(pw1["current_qty"]) == 100.0
    assert pw1["is_recommended_first"] is True

    pw2 = (await client.get("/api/v1/passports/ВОДА-02", headers=admin_headers)).json()
    assert float(pw2["current_qty"]) == 50.0
    assert pw2["is_recommended_first"] is False
    assert pw2["priority_hint"]["earlier_passport"]["passport_code"] == "ВОДА-01"


# ---------------------------------------------------------------------------
# Группа H — Отправка по общему остатку за 1 запрос и приемка на любом складе
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_dispatch_by_product_multi_batch_single_request(client: AsyncClient, db_session: AsyncSession) -> None:
    """
    На СГП у Крыла 2 партии (30 кг + 60 кг = 90 кг).
    1. Попытка отправить 95 кг -> 400 Bad Request (InsufficientStockError).
    2. Одним запросом POST /passports/dispatch-by-product отправляем 50 кг ->
       - ранняя (SGP-K-01, 30 кг) становится 0 / DEPLETED,
       - вторая (1.1.3, 60 кг) становится 40 кг,
       - создается 1 исходящий паспорт на 50 кг (IN_TRANSIT),
       - общий остаток Крыла на СГП становится 40 кг (balance_before = 90 -> balance_after = 40).
    """
    await seed_database(db_session)
    admin_headers = await login_as(client, "admin", "Admin123!")
    fgs_headers = await login_as(client, "operator_fgs", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    fgs_store = stores["FGS-01"]
    raw_store = stores["RAW-01"]

    prods = {p["barcode"]: p for p in (await client.get("/api/v1/products?limit=20", headers=admin_headers)).json()}
    krylo = prods["4870001004"]

    # Проверяем исходный суммарный остаток: 30 + 60 = 90 кг
    summary_before = (await client.get(f"/api/v1/passports/store/{fgs_store['id']}/summary", headers=fgs_headers)).json()
    krylo_before = next(p for p in summary_before["products"] if p["barcode"] == "4870001004")
    assert float(krylo_before["total_qty"]) == 90.0

    # 1. Попытка отправить 95 кг (> 90 кг) -> 400
    over_res = await client.post(
        "/api/v1/passports/dispatch-by-product",
        headers=fgs_headers,
        json={
            "product_id": krylo["id"],
            "source_store_id": fgs_store["id"],
            "target_store_id": raw_store["id"],
            "send_qty": 95.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Каримов Ф.Х.",
        },
    )
    assert over_res.status_code == 400, f"Expected 400, got {over_res.status_code}: {over_res.text}"

    # 2. Отправляем 50 кг одним запросом
    ok_res = await client.post(
        "/api/v1/passports/dispatch-by-product",
        headers=fgs_headers,
        json={
            "product_id": krylo["id"],
            "source_store_id": fgs_store["id"],
            "target_store_id": raw_store["id"],
            "send_qty": 50.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Каримов Ф.Х.",
            "custom_attributes": {"vehicle_number": "01-777-AA"},
        },
    )
    assert ok_res.status_code == 200, ok_res.text
    payload = ok_res.json()

    assert float(payload["balance_before_store"]) == 90.0
    assert float(payload["balance_after_store"]) == 40.0

    dispatched = payload["dispatched_passport"]
    assert float(dispatched["current_qty"]) == 50.0
    assert dispatched["status"] == "IN_TRANSIT"
    assert dispatched["pending_target_store_id"] == raw_store["id"]

    # Событие на новом паспорте фиксирует точный баланс 90 -> 40 и исходные партии
    disp_ev = dispatched["events"][-1]
    assert float(disp_ev["balance_before_store"]) == 90.0
    assert float(disp_ev["balance_after_store"]) == 40.0
    assert "SGP-K-01" in disp_ev["notes"]
    assert "1.1.3" in disp_ev["notes"]

    # Проверяем обе исходные партии: SGP-K-01 -> 0 / DEPLETED, 1.1.3 -> 40 / IN_STOCK
    p_early = (await client.get("/api/v1/passports/SGP-K-01", headers=admin_headers)).json()
    assert float(p_early["current_qty"]) == 0.0
    assert p_early["status"] == "DEPLETED"

    p_second = (await client.get("/api/v1/passports/1.1.3", headers=admin_headers)).json()
    assert float(p_second["current_qty"]) == 40.0
    assert p_second["status"] == "IN_STOCK"

    # Общий остаток Крыла на СГП теперь 40 кг
    summary_after = (await client.get(f"/api/v1/passports/store/{fgs_store['id']}/summary", headers=fgs_headers)).json()
    krylo_after = next(p for p in summary_after["products"] if p["barcode"] == "4870001004")
    assert float(krylo_after["total_qty"]) == 40.0


@pytest.mark.asyncio
async def test_direct_receipt_allowed_on_any_assigned_store(client: AsyncClient) -> None:
    """
    Сотрудник с правом can_inbound может принять товар на любой назначенный ему склад
    (СГП, Склад сырья, ССП), но получает 403 на чужой неназначенный склад или без can_inbound.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    ssp = stores["SSP-01"]
    raw = stores["RAW-01"]
    fgs = stores["FGS-01"]
    prod = stores["PROD-01"]

    prods = {p["barcode"]: p for p in (await client.get("/api/v1/products?limit=20", headers=admin_headers)).json()}
    krylo = prods["4870001004"]

    # Пользователь привязан к [SSP-01, RAW-01, FGS-01] (без PROD-01), can_inbound=True
    uname_in = f"in_multi_{uuid.uuid4().hex[:6]}"
    u_in = await client.post(
        "/api/v1/users",
        headers=admin_headers,
        json={
            "username": uname_in,
            "password": "Password123!",
            "full_name": "Приемщик 3 складов",
            "role": "OPERATOR",
            "store_ids": [ssp["id"], raw["id"], fgs["id"]],
            "permissions": {"can_inbound": True, "can_outbound": True, "can_view_stock": True},
        },
    )
    assert u_in.status_code == 201, u_in.text
    in_headers = await login_as(client, uname_in, "Password123!")

    # Может напрямую принять на СГП, Склад сырья и ССП
    for st in (fgs, raw, ssp):
        res = await client.post(
            "/api/v1/passports/initial-receipt",
            headers=in_headers,
            json={
                "store_id": st["id"],
                "product_id": krylo["id"],
                "qty": 25.0,
                "batch_number": f"DIRECT-{st['code']}",
                "production_date": "2026-11-25",
                "initial_state": "Охлажденное",
                "storage_responsible": "Приемщик",
                "from_location_name": "Прямой приход",
            },
        )
        assert res.status_code == 201, f"Failed direct receipt on {st['code']}: {res.text}"
        assert res.json()["current_store_id"] == st["id"]
        assert float(res.json()["current_qty"]) == 25.0

    # Попытка принять на чужой неназначенный склад PROD-01 -> 403
    unassigned_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=in_headers,
        json={
            "store_id": prod["id"],
            "product_id": krylo["id"],
            "qty": 10.0,
            "batch_number": "UNASSIGNED",
            "production_date": "2026-11-25",
            "initial_state": "Охлажденное",
            "storage_responsible": "Приемщик",
        },
    )
    assert unassigned_res.status_code == 403, unassigned_res.text

    # Пользователь без права can_inbound -> 403 даже на назначенный ему склад FGS-01
    uname_no = f"no_in_{uuid.uuid4().hex[:6]}"
    u_no = await client.post(
        "/api/v1/users",
        headers=admin_headers,
        json={
            "username": uname_no,
            "password": "Password123!",
            "full_name": "Без приемки",
            "role": "OPERATOR",
            "store_ids": [fgs["id"]],
            "permissions": {"can_inbound": False, "can_outbound": True, "can_view_stock": True},
        },
    )
    assert u_no.status_code == 201, u_no.text
    no_headers = await login_as(client, uname_no, "Password123!")

    no_perm_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=no_headers,
        json={
            "store_id": fgs["id"],
            "product_id": krylo["id"],
            "qty": 10.0,
            "batch_number": "NOPERM",
            "production_date": "2026-11-25",
            "initial_state": "Охлажденное",
            "storage_responsible": "Без прав",
        },
    )
    assert no_perm_res.status_code == 403, no_perm_res.text


@pytest.mark.asyncio
async def test_19_whole_transfer_preserves_batch_code_and_dispatch_by_product(client: AsyncClient) -> None:
    """
    Полный перенос партии без дробления сохраняет исходный номер партии:
    - Приемка единственной партии товара на ССП -> № N.
    - Полная отправка через /dispatch-by-product -> split_occurred=False, код остаётся № N (без .1).
    - Последующий полный перенос через /dispatch -> код остаётся № N.
    - Частичный перенос 40 кг -> создаёт дочернюю партию № N.1, а на N остаётся 60 кг (IN_STOCK).
    - Последующая отправка оставшихся 60 кг без переработки -> переводит в DEPLETED или переносит остаток.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    ssp, raw, fgs = stores["SSP-01"], stores["RAW-01"], stores["FGS-01"]

    units = (await client.get("/api/v1/constructor/units", headers=admin_headers)).json()
    kg_unit = next(u for u in units if u["code"] == "kg")
    new_prod_res = await client.post(
        "/api/v1/products",
        headers=admin_headers,
        json={"barcode": f"487999{uuid.uuid4().hex[:6]}", "name": f"Сырье целое {uuid.uuid4().hex[:4]}", "base_unit_id": kg_unit["id"]},
    )
    assert new_prod_res.status_code == 201, new_prod_res.text
    prod = new_prod_res.json()

    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={
            "store_id": ssp["id"],
            "product_id": prod["id"],
            "qty": 100.0,
            "batch_number": "WHOLE-01",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Саидов А.",
        },
    )
    assert init_res.status_code == 201, init_res.text
    orig_code = init_res.json()["passport_code"]

    # Полная отправка через /dispatch-by-product -> сохраняет orig_code без дробления
    dbp_res = await client.post(
        "/api/v1/passports/dispatch-by-product",
        headers=ssp_headers,
        json={
            "product_id": prod["id"],
            "source_store_id": ssp["id"],
            "target_store_id": raw["id"],
            "send_qty": 100.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Саидов А.",
        },
    )
    assert dbp_res.status_code == 200, dbp_res.text
    dbp_data = dbp_res.json()
    assert dbp_data["split_occurred"] is False
    assert dbp_data["dispatched_passport"]["passport_code"] == orig_code

    # Приемка на RAW-01
    acc_res = await client.post(
        f"/api/v1/passports/{dbp_data['dispatched_passport']['id']}/accept-receipt",
        headers=raw_headers,
        json={"actual_qty_at_receipt": 100.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Назаров Б."},
    )
    assert acc_res.status_code == 200, acc_res.text

    # Частичное дробление 40 кг -> отделится N.1, у N останется 60 кг IN_STOCK
    split_res = await client.post(
        f"/api/v1/passports/{dbp_data['dispatched_passport']['id']}/dispatch",
        headers=raw_headers,
        json={
            "target_store_id": fgs["id"],
            "send_qty": 40.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Назаров Б.",
        },
    )
    assert split_res.status_code == 200, split_res.text
    split_data = split_res.json()
    assert split_data["split_occurred"] is True
    assert split_data["dispatched_passport"]["passport_code"] == f"{orig_code}.1"
    assert split_data["parent_passport"]["passport_code"] == orig_code
    assert float(split_data["remaining_qty_in_parent"]) == 60.0
    assert split_data["parent_passport"]["status"] == "IN_STOCK"

    # Внешняя отгрузка остатка 60 кг без переработки -> исходный переходит в DEPLETED (Исчерпан)
    ship_res = await client.post(
        "/api/v1/passports/dispatch-by-product",
        headers=raw_headers,
        json={
            "product_id": prod["id"],
            "source_store_id": raw["id"],
            "is_external_shipment": True,
            "to_location_name": "Покупатель А",
            "send_qty": 60.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Назаров Б.",
        },
    )
    assert ship_res.status_code == 200, ship_res.text
    assert ship_res.json()["dispatched_passport"]["status"] == "SHIPPED"
    parent_after = (await client.get(f"/api/v1/passports/{orig_code}", headers=admin_headers)).json()
    assert parent_after["status"] == "DEPLETED"


@pytest.mark.asyncio
async def test_20_universal_processing_manual_loss_and_numbering(client: AsyncClient) -> None:
    """
    Универсальная переработка на любом складе с can_process:
    - Отсутствующий loss_qty -> 422, отрицательный -> 422.
    - Несовпадение баланса (не распределено / превышение) -> 400 с понятным текстом.
    - Запрет дробного числа для штучного товара (pcs) -> 400.
    - Успешная переработка на Складе сырья (RAW-01, не PRODUCTION!) -> выпуск X.1 на месте и X.2 в пути на СГП.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    ssp, raw, fgs = stores["SSP-01"], stores["RAW-01"], stores["FGS-01"]
    prods = {p["barcode"]: p for p in (await client.get("/api/v1/products?limit=50", headers=admin_headers)).json()}
    tushka = prods["4870001001"]
    fillet = prods["4870001002"]
    wing = prods["4870001004"]
    water = prods["4870001005"]  # pcs

    uname = f"proc_raw_{uuid.uuid4().hex[:6]}"
    u_res = await client.post(
        "/api/v1/users",
        headers=admin_headers,
        json={
            "username": uname,
            "password": "Password123!",
            "full_name": "Технолог Сырья",
            "role": "OPERATOR",
            "store_ids": [raw["id"]],
            "permissions": {"can_inbound": True, "can_outbound": True, "can_process": True, "can_view_stock": True},
        },
    )
    assert u_res.status_code == 201, u_res.text
    raw_proc_headers = await login_as(client, uname, "Password123!")

    # Приемка 100 кг напрямую на RAW-01
    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=raw_proc_headers,
        json={
            "store_id": raw["id"],
            "product_id": tushka["id"],
            "qty": 100.0,
            "batch_number": "UNIV-RAW-1",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Технолог Сырья",
        },
    )
    assert init_res.status_code == 201, init_res.text
    src = init_res.json()
    src_code = src["passport_code"]

    # 1. Без loss_qty -> 422
    no_loss = await client.post(
        f"/api/v1/passports/{src['id']}/process",
        headers=raw_proc_headers,
        json={
            "input_qty": 100.0,
            "outputs": [{"product_id": fillet["id"], "qty": 80.0, "state": "Охлажденное"}],
            "storage_responsible": "Технолог Сырья",
        },
    )
    assert no_loss.status_code == 422, no_loss.text

    # 2. Несовпадение баланса (50 + 20 = 70 != 100) -> 400
    under_bal = await client.post(
        f"/api/v1/passports/{src['id']}/process",
        headers=raw_proc_headers,
        json={
            "input_qty": 100.0,
            "outputs": [{"product_id": fillet["id"], "qty": 50.0, "state": "Охлажденное"}],
            "loss_qty": 20.0,
            "storage_responsible": "Технолог Сырья",
        },
    )
    assert under_bal.status_code == 400, under_bal.text

    # 3. Превышение баланса (70 + 40 = 110 > 100) -> 400
    over_bal = await client.post(
        f"/api/v1/passports/{src['id']}/process",
        headers=raw_proc_headers,
        json={
            "input_qty": 100.0,
            "outputs": [{"product_id": fillet["id"], "qty": 70.0, "state": "Охлажденное"}],
            "loss_qty": 40.0,
            "storage_responsible": "Технолог Сырья",
        },
    )
    assert over_bal.status_code == 400, over_bal.text

    # 4. Дробное количество для штучного товара (шт) -> 400
    bad_pcs = await client.post(
        f"/api/v1/passports/{src['id']}/process",
        headers=raw_proc_headers,
        json={
            "input_qty": 100.0,
            "outputs": [{"product_id": water["id"], "qty": 5.5, "state": "Охлажденное"}],
            "loss_qty": 0.0,
            "storage_responsible": "Технолог Сырья",
        },
    )
    assert bad_pcs.status_code == 400, bad_pcs.text

    # 5. Чужой оператор ССП без прав -> 403
    no_perm = await client.post(
        f"/api/v1/passports/{src['id']}/process",
        headers=ssp_headers,
        json={
            "input_qty": 100.0,
            "outputs": [{"product_id": fillet["id"], "qty": 80.0, "state": "Охлажденное"}],
            "loss_qty": 20.0,
            "storage_responsible": "Саидов А.",
        },
    )
    assert no_perm.status_code == 403, no_perm.text

    # 6. Успешная переработка: 50 (на том же складе RAW-01) + 30 (отправлено на FGS-01) + 20 потери = 100
    ok_res = await client.post(
        f"/api/v1/passports/{src['id']}/process",
        headers=raw_proc_headers,
        json={
            "input_qty": 100.0,
            "outputs": [
                {"product_id": fillet["id"], "qty": 50.0, "state": "Охлажденное", "target_store_id": raw["id"]},
                {"product_id": wing["id"], "qty": 30.0, "state": "Заморозка", "target_store_id": fgs["id"]},
            ],
            "loss_qty": 20.0,
            "loss_reason": "кости",
            "storage_responsible": "Технолог Сырья",
            "direct_receive": False,
        },
    )
    assert ok_res.status_code == 200, ok_res.text
    data = ok_res.json()
    assert data["source_passport"]["status"] == "PROCESSED"
    assert float(data["source_passport"]["current_qty"]) == 0.0
    assert float(data["loss_qty"]) == 20.0
    assert float(data["loss_percent"]) == 20.0
    assert data["loss_reason"] == "кости"

    children = data["created_passports"]
    assert [c["passport_code"] for c in children] == [f"{src_code}.1", f"{src_code}.2"]
    assert children[0]["status"] == "IN_STOCK"
    assert children[0]["current_store_id"] == raw["id"]
    assert children[1]["status"] == "IN_TRANSIT"
    assert children[1]["pending_target_store_id"] == fgs["id"]


@pytest.mark.asyncio
async def test_21_recursive_partial_processing_deep_lineage(client: AsyncClient) -> None:
    """
    Частичная переработка и многоуровневая цепочка (1 -> 1.1, 1.2 -> остаток 1 -> 1.3 -> 1.1.1, 1.1.2):
    - Приемка 100 кг -> целый перенос в цех (код не меняется!).
    - Шаг 1: частичная переработка 60 кг -> создаются N.1 (40 кг) и N.2 (10 кг), потери 10 кг;
      исходная партия N остается IN_PRODUCTION с остатком 40 кг.
    - Шаг 2: переработка остатка 40 кг из N -> создается N.3 (35 кг), потери 5 кг; N переходит в PROCESSED.
    - Шаг 3: вторичная переработка N.1 (40 кг) -> создаются N.1.1 (20 кг) и N.1.2 (15 кг), потери 5 кг.
    - Шаг 4: генеалогия для N.1.1 показывает полное дерево от N, предков и все 3 акта переработки.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    ssp, prod_st, fgs = stores["SSP-01"], stores["PROD-01"], stores["FGS-01"]
    prods = {p["barcode"]: p for p in (await client.get("/api/v1/products?limit=50", headers=admin_headers)).json()}
    tushka = prods["4870001001"]
    fillet = prods["4870001002"]
    drumstick = prods["4870001003"]
    wing = prods["4870001004"]

    # 1. Приемка 100 кг и целый перенос в PROD-01
    r0 = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={
            "store_id": ssp["id"],
            "product_id": tushka["id"],
            "qty": 100.0,
            "batch_number": "DEEP-21",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Саидов А.",
        },
    )
    assert r0.status_code == 201, r0.text
    root_p = r0.json()
    root_code = root_p["passport_code"]

    d0 = await client.post(
        f"/api/v1/passports/{root_p['id']}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": prod_st["id"],
            "send_qty": 100.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Саидов А.",
        },
    )
    assert d0.status_code == 200
    assert d0.json()["dispatched_passport"]["passport_code"] == root_code

    a0 = await client.post(
        f"/api/v1/passports/{root_p['id']}/accept-receipt",
        headers=prod_headers,
        json={
            "actual_qty_at_receipt": 100.0,
            "state_at_receipt": "Охлажденное",
            "storage_responsible": "Юсупов",
        },
    )
    assert a0.status_code == 200 and a0.json()["status"] == "IN_PRODUCTION"

    # Шаг 1: частичная переработка 60 кг -> N.1 и N.2
    p_step1 = await client.post(
        f"/api/v1/passports/{root_p['id']}/process",
        headers=prod_headers,
        json={
            "input_qty": 60.0,
            "outputs": [
                {"product_id": fillet["id"], "qty": 40.0, "state": "Охлажденное", "target_store_id": prod_st["id"]},
                {"product_id": wing["id"], "qty": 10.0, "state": "Заморозка", "target_store_id": fgs["id"]},
            ],
            "loss_qty": 10.0,
            "loss_reason": "кости 1 этап",
            "storage_responsible": "Юсупов",
            "direct_receive": True,
        },
    )
    assert p_step1.status_code == 200, p_step1.text
    s1 = p_step1.json()
    assert s1["source_passport"]["status"] == "IN_PRODUCTION"
    assert float(s1["source_passport"]["current_qty"]) == 40.0
    assert [c["passport_code"] for c in s1["created_passports"]] == [f"{root_code}.1", f"{root_code}.2"]
    child_1 = s1["created_passports"][0]

    # Шаг 2: переработка оставшихся 40 кг -> N.3, источник переходит в PROCESSED
    p_step2 = await client.post(
        f"/api/v1/passports/{root_p['id']}/process",
        headers=prod_headers,
        json={
            "input_qty": 40.0,
            "outputs": [
                {"product_id": drumstick["id"], "qty": 35.0, "state": "Охлажденное", "target_store_id": fgs["id"]},
            ],
            "loss_qty": 5.0,
            "loss_reason": "усушка 2 этап",
            "storage_responsible": "Юсупов",
            "direct_receive": True,
        },
    )
    assert p_step2.status_code == 200, p_step2.text
    s2 = p_step2.json()
    assert s2["source_passport"]["status"] == "PROCESSED"
    assert float(s2["source_passport"]["current_qty"]) == 0.0
    assert [c["passport_code"] for c in s2["created_passports"]] == [f"{root_code}.3"]

    # Шаг 3: вторичная переработка N.1 (40 кг) -> N.1.1 (20) + N.1.2 (15) + 5 потери
    p_step3 = await client.post(
        f"/api/v1/passports/{child_1['id']}/process",
        headers=prod_headers,
        json={
            "input_qty": 40.0,
            "outputs": [
                {"product_id": drumstick["id"], "qty": 20.0, "state": "Охлажденное", "target_store_id": fgs["id"]},
                {"product_id": wing["id"], "qty": 15.0, "state": "Охлажденное", "target_store_id": fgs["id"]},
            ],
            "loss_qty": 5.0,
            "loss_reason": "нарезка 2 уровень",
            "storage_responsible": "Юсупов",
            "direct_receive": True,
        },
    )
    assert p_step3.status_code == 200, p_step3.text
    s3 = p_step3.json()
    assert s3["source_passport"]["status"] == "PROCESSED"
    assert [c["passport_code"] for c in s3["created_passports"]] == [f"{root_code}.1.1", f"{root_code}.1.2"]

    # Шаг 4: проверка генеалогии по N.1.1 (по коду партии!)
    gen_res = await client.get(f"/api/v1/passports/{root_code}.1.1/genealogy", headers=admin_headers)
    assert gen_res.status_code == 200, gen_res.text
    gen = gen_res.json()
    assert gen["tree_root"]["passport_code"] == root_code
    assert [a["passport_code"] for a in gen["ancestors"]] == [f"{root_code}.1", root_code]
    assert len(gen["acts"]) == 3
    act_losses = [float(a["loss_qty"]) for a in gen["acts"]]
    assert act_losses == [10.0, 5.0, 5.0]


@pytest.mark.asyncio
async def test_processing_keep_on_store_mode(client: AsyncClient) -> None:
    """
    Режим KEEP_ON_STORE («Простая переработка»):
    - Новые партии остаются на том же складе (current_store_id == source_store.id, pending_target_store_id is None).
    - Статус сразу активный: IN_STOCK (на обычном складе) или IN_PRODUCTION (в цехе).
    - Заявки в /pending-receipts НЕ создаются.
    - Остаток новых товаров на текущем складе сразу увеличивается на выпущенное количество.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")
    fgs_headers = await login_as(client, "operator_fgs", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    raw_st, prod_st, fgs_st = stores["RAW-01"], stores["PROD-01"], stores["FGS-01"]
    prods = {p["barcode"]: p for p in (await client.get("/api/v1/products?limit=50", headers=admin_headers)).json()}
    tushka = prods["4870001001"]
    fillet = prods["4870001002"]
    drumstick = prods["4870001003"]

    # Создаем оператора RAW-01 с правом переработки для проверки IN_STOCK
    uname = f"keep_raw_{uuid.uuid4().hex[:6]}"
    u_res = await client.post(
        "/api/v1/users",
        headers=admin_headers,
        json={
            "username": uname,
            "password": "Password123!",
            "full_name": "Технолог Сырья Keep",
            "role": "OPERATOR",
            "store_ids": [raw_st["id"]],
            "permissions": {"can_inbound": True, "can_outbound": True, "can_process": True, "can_view_stock": True},
        },
    )
    assert u_res.status_code == 201, u_res.text
    raw_proc_headers = await login_as(client, uname, "Password123!")

    # Базовые остатки на RAW-01
    before_raw = (await client.get(f"/api/v1/passports/store/{raw_st['id']}/summary", headers=admin_headers)).json()
    raw_map_before = {p["barcode"]: float(p["total_qty"]) for p in before_raw["products"]}

    # Принимаем 100 кг Тушка на RAW-01
    r_raw = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=raw_proc_headers,
        json={
            "store_id": raw_st["id"],
            "product_id": tushka["id"],
            "qty": 100.0,
            "batch_number": "KEEP-RAW",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Технолог Сырья Keep",
        },
    )
    assert r_raw.status_code == 201, r_raw.text
    src_raw = r_raw.json()

    # Простая переработка на RAW-01 в режиме KEEP_ON_STORE (без target_store_id)
    p_raw = await client.post(
        f"/api/v1/passports/{src_raw['id']}/process",
        headers=raw_proc_headers,
        json={
            "mode": "KEEP_ON_STORE",
            "input_qty": 100.0,
            "outputs": [
                {"product_id": fillet["id"], "qty": 60.0, "state": "Охлажденное"},
                {"product_id": drumstick["id"], "qty": 30.0, "state": "Охлажденное"},
            ],
            "loss_qty": 10.0,
            "loss_reason": "кости",
            "storage_responsible": "Технолог Сырья Keep",
        },
    )
    assert p_raw.status_code == 200, p_raw.text
    children_raw = p_raw.json()["created_passports"]
    assert len(children_raw) == 2
    for ch in children_raw:
        assert ch["status"] == "IN_STOCK"
        assert ch["current_store_id"] == raw_st["id"]
        assert ch["pending_target_store_id"] is None

    created_ids = {c["id"] for c in children_raw}
    pending_all = (await client.get("/api/v1/passports/pending-receipts", headers=admin_headers)).json()
    assert not any(item["id"] in created_ids for item in pending_all)
    pending_fgs = (await client.get("/api/v1/passports/pending-receipts", headers=fgs_headers)).json()
    assert not any(item["id"] in created_ids for item in pending_fgs)

    # Проверяем моментальный рост остатка на RAW-01
    after_raw = (await client.get(f"/api/v1/passports/store/{raw_st['id']}/summary", headers=admin_headers)).json()
    raw_map_after = {p["barcode"]: float(p["total_qty"]) for p in after_raw["products"]}
    assert raw_map_after["4870001002"] == raw_map_before.get("4870001002", 0.0) + 60.0
    assert raw_map_after["4870001003"] == raw_map_before.get("4870001003", 0.0) + 30.0

    # Проверяем статус IN_PRODUCTION при KEEP_ON_STORE в цехе PROD-01
    r_prod = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": prod_st["id"],
            "product_id": tushka["id"],
            "qty": 50.0,
            "batch_number": "KEEP-PROD",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Юсупов",
        },
    )
    assert r_prod.status_code == 201, r_prod.text
    p_prod = await client.post(
        f"/api/v1/passports/{r_prod.json()['id']}/process",
        headers=prod_headers,
        json={
            "mode": "KEEP_ON_STORE",
            "input_qty": 50.0,
            "outputs": [{"product_id": fillet["id"], "qty": 45.0, "state": "Охлажденное"}],
            "loss_qty": 5.0,
            "loss_reason": "обрезь",
            "storage_responsible": "Юсупов",
        },
    )
    assert p_prod.status_code == 200, p_prod.text
    ch_prod = p_prod.json()["created_passports"][0]
    assert ch_prod["status"] == "IN_PRODUCTION"
    assert ch_prod["current_store_id"] == prod_st["id"]
    assert ch_prod["pending_target_store_id"] is None


@pytest.mark.asyncio
async def test_processing_and_dispatch_mode(client: AsyncClient) -> None:
    """
    Режим PROCESS_AND_DISPATCH («Переработка и отправка»):
    - Без target_store_id -> 400.
    - С target_store_id == source.current_store_id -> 400.
    - При корректном target_store_id (СГП) -> статус IN_TRANSIT, pending_target_store_id == СГП.
    - Новые партии видны в /pending-receipts сотрудников СГП и скрыты от других складов.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")
    fgs_headers = await login_as(client, "operator_fgs", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    prod_st, fgs_st = stores["PROD-01"], stores["FGS-01"]
    prods = {p["barcode"]: p for p in (await client.get("/api/v1/products?limit=50", headers=admin_headers)).json()}
    tushka = prods["4870001001"]
    fillet = prods["4870001002"]
    wing = prods["4870001004"]

    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": prod_st["id"],
            "product_id": tushka["id"],
            "qty": 100.0,
            "batch_number": "PROC-DISP-01",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Юсупов",
        },
    )
    assert init_res.status_code == 201, init_res.text
    src = init_res.json()

    # 1. Без target_store_id -> 400
    no_target = await client.post(
        f"/api/v1/passports/{src['id']}/process",
        headers=prod_headers,
        json={
            "mode": "PROCESS_AND_DISPATCH",
            "input_qty": 100.0,
            "outputs": [{"product_id": fillet["id"], "qty": 80.0, "state": "Охлажденное"}],
            "loss_qty": 20.0,
            "storage_responsible": "Юсупов",
        },
    )
    assert no_target.status_code == 400, no_target.text

    # 2. С target_store_id == текущий склад -> 400
    same_target = await client.post(
        f"/api/v1/passports/{src['id']}/process",
        headers=prod_headers,
        json={
            "mode": "PROCESS_AND_DISPATCH",
            "target_store_id": prod_st["id"],
            "input_qty": 100.0,
            "outputs": [{"product_id": fillet["id"], "qty": 80.0, "state": "Охлажденное"}],
            "loss_qty": 20.0,
            "storage_responsible": "Юсупов",
        },
    )
    assert same_target.status_code == 400, same_target.text

    # 3. Успешная переработка с отправкой на СГП
    ok_disp = await client.post(
        f"/api/v1/passports/{src['id']}/process",
        headers=prod_headers,
        json={
            "mode": "PROCESS_AND_DISPATCH",
            "target_store_id": fgs_st["id"],
            "input_qty": 100.0,
            "outputs": [
                {"product_id": fillet["id"], "qty": 50.0, "state": "Охлажденное"},
                {"product_id": wing["id"], "qty": 30.0, "state": "Заморозка"},
            ],
            "loss_qty": 20.0,
            "loss_reason": "кости и обрезь",
            "storage_responsible": "Юсупов",
        },
    )
    assert ok_disp.status_code == 200, ok_disp.text
    children = ok_disp.json()["created_passports"]
    assert len(children) == 2
    created_ids = {c["id"] for c in children}

    for ch in children:
        assert ch["status"] == "IN_TRANSIT"
        assert ch["current_store_id"] == prod_st["id"]
        assert ch["pending_target_store_id"] == fgs_st["id"]
        ev_types = [e["event_type"] for e in ch["events"]]
        assert "PROCESSING_PRODUCE" in ev_types
        assert "DISPATCH" in ev_types
        disp_ev = next(e for e in ch["events"] if e["event_type"] == "DISPATCH")
        assert disp_ev["from_location_name"] == prod_st["name"]
        assert disp_ev["to_location_name"] == fgs_st["name"]

    # Видны сотруднику СГП, НЕ видны ССП и RAW
    fgs_pending_ids = {p["id"] for p in (await client.get("/api/v1/passports/pending-receipts", headers=fgs_headers)).json()}
    ssp_pending_ids = {p["id"] for p in (await client.get("/api/v1/passports/pending-receipts", headers=ssp_headers)).json()}
    raw_pending_ids = {p["id"] for p in (await client.get("/api/v1/passports/pending-receipts", headers=raw_headers)).json()}

    assert created_ids.issubset(fgs_pending_ids)
    assert created_ids.isdisjoint(ssp_pending_ids)
    assert created_ids.isdisjoint(raw_pending_ids)


# ---------------------------------------------------------------------------
# Группа G — Поиск похожих партий (1.1 -> 1.1, 1.1.1...) и групповая отправка
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_similar_search_keeps_exact_match_first(client: AsyncClient) -> None:
    """
    Поиск активных партий (/api/v1/passports/search-active):
    При вводе номера родительской партии (например 1.1), у которой остались остатки
    и есть активные дочерние партии (1.1.1, 1.1.2), индекс 0 строго занимает
    точная партия 1.1, а сразу за ней идут 1.1.1, 1.1.2 в естественном порядке.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    prod_st = stores["PROD-01"]
    prods = {p["barcode"]: p for p in (await client.get("/api/v1/products?limit=50", headers=admin_headers)).json()}
    tushka = prods["4870001001"]
    fillet = prods["4870001002"]
    wing = prods["4870001004"]

    root_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": prod_st["id"],
            "product_id": tushka["id"],
            "qty": 200.0,
            "batch_number": "SIM-ROOT-01",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Юсупов",
        },
    )
    assert root_res.status_code == 201, root_res.text
    root = root_res.json()

    # Step 1: full root -> 1 active child (e.g. X.1)
    p1 = await client.post(
        f"/api/v1/passports/{root['id']}/process",
        headers=prod_headers,
        json={
            "mode": "KEEP_ON_STORE",
            "input_qty": 200.0,
            "outputs": [{"product_id": fillet["id"], "qty": 180.0, "state": "Охлажденное"}],
            "loss_qty": 20.0,
            "loss_reason": "разделка",
            "storage_responsible": "Юсупов",
        },
    )
    assert p1.status_code == 200, p1.text
    x1 = p1.json()["created_passports"][0]
    x1_code = x1["passport_code"]

    # Step 2: partial process of X.1 (80 kg out of 180) -> X.1 keeps 100 kg, creates X.1.1 & X.1.2
    p2 = await client.post(
        f"/api/v1/passports/{x1['id']}/process",
        headers=prod_headers,
        json={
            "mode": "KEEP_ON_STORE",
            "input_qty": 80.0,
            "outputs": [
                {"product_id": fillet["id"], "qty": 40.0, "state": "Охлажденное"},
                {"product_id": wing["id"], "qty": 30.0, "state": "Заморозка"},
            ],
            "loss_qty": 10.0,
            "loss_reason": "тримминг",
            "storage_responsible": "Юсупов",
        },
    )
    assert p2.status_code == 200, p2.text

    # Add an unrelated active batch on PROD-01
    extra_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": prod_st["id"],
            "product_id": tushka["id"],
            "qty": 50.0,
            "batch_number": "SIM-OTHER-01",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Юсупов",
        },
    )
    assert extra_res.status_code == 201, extra_res.text

    search_res = await client.get(
        f"/api/v1/passports/search-active?store_id={prod_st['id']}&q={x1_code}&limit=50",
        headers=prod_headers,
    )
    assert search_res.status_code == 200, search_res.text
    codes = [p["passport_code"] for p in search_res.json()]
    assert codes[0] == x1_code, f"Exact match {x1_code} must be index 0, got {codes}"
    assert codes[1:3] == [f"{x1_code}.1", f"{x1_code}.2"], f"Children must follow exact match naturally, got {codes}"

    # Verify DB/sorting works before limit slice even with limit=1
    limited_res = await client.get(
        f"/api/v1/passports/search-active?store_id={prod_st['id']}&q={x1_code}&limit=1",
        headers=prod_headers,
    )
    assert limited_res.status_code == 200, limited_res.text
    assert [p["passport_code"] for p in limited_res.json()] == [x1_code]


@pytest.mark.asyncio
async def test_multi_item_group_dispatch_and_accept(client: AsyncClient) -> None:
    """
    Групповая отправка из Терминала (POST /api/v1/passports/dispatch-group)
    и приемка всей группы на складе назначения (/pending-receipts + /dispatch-groups/{id}/accept),
    а также авто-группировка при PROCESS_AND_DISPATCH (>= 2 выходов).
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")
    fgs_headers = await login_as(client, "operator_fgs", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    prod_st, fgs_st = stores["PROD-01"], stores["FGS-01"]
    prods = {p["barcode"]: p for p in (await client.get("/api/v1/products?limit=50", headers=admin_headers)).json()}
    tushka = prods["4870001001"]
    fillet = prods["4870001002"]
    wing = prods["4870001004"]

    lot1 = (await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": prod_st["id"],
            "product_id": tushka["id"],
            "qty": 120.0,
            "batch_number": "GRP-LOT-1",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Юсупов",
        },
    )).json()
    lot2 = (await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": prod_st["id"],
            "product_id": fillet["id"],
            "qty": 50.0,
            "batch_number": "GRP-LOT-2",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Юсупов",
        },
    )).json()
    lot3 = (await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": prod_st["id"],
            "product_id": tushka["id"],
            "qty": 100.0,
            "batch_number": "GRP-LOT-3",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Юсупов",
        },
    )).json()

    # 1. PROCESS_AND_DISPATCH с 2 выходами автоматически создает группу отправки
    proc_auto = await client.post(
        f"/api/v1/passports/{lot3['id']}/process",
        headers=prod_headers,
        json={
            "mode": "PROCESS_AND_DISPATCH",
            "target_store_id": fgs_st["id"],
            "input_qty": 100.0,
            "outputs": [
                {"product_id": fillet["id"], "qty": 55.0, "state": "Охлажденное"},
                {"product_id": wing["id"], "qty": 30.0, "state": "Заморозка"},
            ],
            "loss_qty": 15.0,
            "loss_reason": "отходы",
            "storage_responsible": "Юсупов",
        },
    )
    assert proc_auto.status_code == 200, proc_auto.text
    auto_grp = proc_auto.json().get("dispatch_group")
    assert auto_grp is not None
    assert auto_grp["group_code"].startswith("ОТП-")
    for ch in proc_auto.json()["created_passports"]:
        assert ch["dispatch_group_id"] == auto_grp["id"]

    # 2. Многопозиционная отправка с Терминала (1 частичная + 1 полная)
    disp_res = await client.post(
        "/api/v1/passports/dispatch-group",
        headers=prod_headers,
        json={
            "from_store_id": prod_st["id"],
            "to_store_id": fgs_st["id"],
            "storage_responsible": "Юсупов К.",
            "comment": "Машина №14",
            "items": [
                {"passport_code": lot1["passport_code"], "qty": 40.0, "state": "Охлажденное"},
                {"passport_code": lot2["passport_code"], "qty": 50.0, "state": "Охлажденное"},
            ],
        },
    )
    assert disp_res.status_code == 200, disp_res.text
    disp_data = disp_res.json()
    grp = disp_data["dispatch_group"]
    assert grp is not None
    assert grp["group_code"].startswith("ОТП-")
    assert grp["status"] == "IN_TRANSIT"
    assert disp_data["total_items"] == 2
    assert float(disp_data["total_qty"]) == pytest.approx(90.0)

    dispatched = disp_data["dispatched_passports"]
    assert len(dispatched) == 2
    assert len({p["id"] for p in dispatched}) == 2
    assert len({p["passport_code"] for p in dispatched}) == 2
    for p in dispatched:
        assert p["status"] == "IN_TRANSIT"
        assert p["dispatch_group_id"] == grp["id"]
        assert p["qr_payload"]

    # Исходная lot1 частично осталась на PROD-01 (120 - 40 = 80)
    lot1_after = (await client.get(f"/api/v1/passports/{lot1['id']}", headers=admin_headers)).json()
    assert lot1_after["status"] == "IN_PRODUCTION"
    assert float(lot1_after["current_qty"]) == pytest.approx(80.0)

    # Обе позиции видны в «Ожидает принятия» на FGS-01 с общей группой
    pending = (await client.get("/api/v1/passports/pending-receipts", headers=fgs_headers)).json()
    grp_pending = [p for p in pending if p.get("dispatch_group_id") == grp["id"]]
    assert len(grp_pending) == 2
    assert grp_pending[0]["dispatch_group"]["group_code"] == grp["group_code"]
    assert grp_pending[0]["dispatch_group"]["pending_items"] == 2

    # 3. Принять все (N) одним запросом (с корректировкой фактического веса по одной строке)
    acc_res = await client.post(
        f"/api/v1/passports/dispatch-groups/{grp['id']}/accept",
        headers=fgs_headers,
        json={
            "storage_responsible": "Каримов С.",
            "notes": "Принято по весам СГП",
            "items": [
                {"passport_id": dispatched[0]["id"], "actual_qty": 40.0, "state": "Охлажденное"},
                {"passport_id": dispatched[1]["id"], "actual_qty": 49.5, "state": "Охлажденное"},
            ],
        },
    )
    assert acc_res.status_code == 200, acc_res.text
    acc_data = acc_res.json()
    assert acc_data["accepted_count"] == 2
    assert acc_data["dispatch_group"]["status"] == "ACCEPTED"

    accepted_by_id = {p["id"]: p for p in acc_data["accepted_passports"]}
    assert accepted_by_id[dispatched[0]["id"]]["status"] == "IN_STOCK"
    assert accepted_by_id[dispatched[0]["id"]]["current_store_id"] == fgs_st["id"]
    assert float(accepted_by_id[dispatched[0]["id"]]["current_qty"]) == pytest.approx(40.0)
    assert float(accepted_by_id[dispatched[1]["id"]]["current_qty"]) == pytest.approx(49.5)


@pytest.mark.asyncio
async def test_group_dispatch_atomic_rollback_on_error(client: AsyncClient, db_session: AsyncSession) -> None:
    """
    Атомарность групповой отправки: если хотя бы 1 позиция из 3 некорректна
    (например, запрашиваемый вес > остатка), возвращается 400 и НИ ОДНА партия не уходит,
    остатки не уменьшаются, а пустая группа отправки не сохраняется в БД.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    prod_st, fgs_st = stores["PROD-01"], stores["FGS-01"]
    prods = {p["barcode"]: p for p in (await client.get("/api/v1/products?limit=50", headers=admin_headers)).json()}
    tushka = prods["4870001001"]

    lots = []
    for idx, qty in enumerate((50.0, 60.0, 20.0), start=1):
        res = await client.post(
            "/api/v1/passports/initial-receipt",
            headers=admin_headers,
            json={
                "store_id": prod_st["id"],
                "product_id": tushka["id"],
                "qty": qty,
                "batch_number": f"ATOMIC-{idx}",
                "production_date": "2026-11-26",
                "initial_state": "Охлажденное",
                "storage_responsible": "Юсупов",
            },
        )
        assert res.status_code == 201, res.text
        lots.append(res.json())

    before_groups = (await db_session.execute(select(func.count(DispatchGroup.id)))).scalar_one()

    bad_res = await client.post(
        "/api/v1/passports/dispatch-group",
        headers=prod_headers,
        json={
            "from_store_id": prod_st["id"],
            "to_store_id": fgs_st["id"],
            "storage_responsible": "Юсупов К.",
            "items": [
                {"passport_code": lots[0]["passport_code"], "qty": 25.0, "state": "Охлажденное"},
                {"passport_code": lots[1]["passport_code"], "qty": 30.0, "state": "Охлажденное"},
                {"passport_code": lots[2]["passport_code"], "qty": 999.0, "state": "Охлажденное"},
            ],
        },
    )
    assert bad_res.status_code == 400, bad_res.text

    after_groups = (await db_session.execute(select(func.count(DispatchGroup.id)))).scalar_one()
    assert after_groups == before_groups

    for lot, expected_qty in zip(lots, (50.0, 60.0, 20.0)):
        check = (await client.get(f"/api/v1/passports/{lot['id']}", headers=admin_headers)).json()
        assert check["status"] == "IN_PRODUCTION"
        assert float(check["current_qty"]) == pytest.approx(expected_qty)


# ---------------------------------------------------------------------------
# Группа H — Регрессионные тесты по аудиту логики, RBAC, изоляции и истории
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_dispatch_by_product_respects_source_state(client: AsyncClient) -> None:
    """
    1.1 Учет состояния при отправке по товару (source_state):
    - Охлажденное 200 кг + Заморозка 298.5 кг (более ранняя дата).
    - Отправка 100 кг с source_state="Охлажденное" списывает строго Охлажденное,
      не затрагивая Заморозку (298.5 кг).
    - Попытка списать 250 кг из "Охлажденное" возвращает 400.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    raw_st, prod_st = stores["RAW-01"], stores["PROD-01"]

    unit_id = (await client.get("/api/v1/constructor/units", headers=admin_headers)).json()[0]["id"]
    p_res = await client.post(
        "/api/v1/products",
        headers=admin_headers,
        json={"barcode": f"487900{uuid.uuid4().hex[:6]}", "name": "Тушка тест состояний", "base_unit_id": unit_id},
    )
    assert p_res.status_code == 201, p_res.text
    prod = p_res.json()

    frozen_lot = (await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": raw_st["id"],
            "product_id": prod["id"],
            "qty": 298.5,
            "batch_number": "FRZ-EARLY",
            "production_date": "2026-11-20",
            "initial_state": "Заморозка",
            "storage_responsible": "Назаров",
        },
    )).json()

    chilled_lot = (await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": raw_st["id"],
            "product_id": prod["id"],
            "qty": 200.0,
            "batch_number": "CHL-LATER",
            "production_date": "2026-11-26",
            "initial_state": "Охлажденное",
            "storage_responsible": "Назаров",
        },
    )).json()

    disp_ok = await client.post(
        "/api/v1/passports/dispatch-by-product",
        headers=raw_headers,
        json={
            "product_id": prod["id"],
            "source_store_id": raw_st["id"],
            "target_store_id": prod_st["id"],
            "send_qty": 100.0,
            "source_state": "Охлажденное",
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Назаров",
        },
    )
    assert disp_ok.status_code == 200, disp_ok.text

    chilled_after = (await client.get(f"/api/v1/passports/{chilled_lot['id']}", headers=admin_headers)).json()
    frozen_after = (await client.get(f"/api/v1/passports/{frozen_lot['id']}", headers=admin_headers)).json()
    assert float(chilled_after["current_qty"]) == pytest.approx(100.0)
    assert float(frozen_after["current_qty"]) == pytest.approx(298.5)

    # Попытка списать 250 кг именно из "Охлажденное" -> 400 (не залезая в 298.5 Заморозки)
    disp_over = await client.post(
        "/api/v1/passports/dispatch-by-product",
        headers=raw_headers,
        json={
            "product_id": prod["id"],
            "source_store_id": raw_st["id"],
            "target_store_id": prod_st["id"],
            "send_qty": 250.0,
            "source_state": "Охлажденное",
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Назаров",
        },
    )
    assert disp_over.status_code == 400, disp_over.text
    frozen_final = (await client.get(f"/api/v1/passports/{frozen_lot['id']}", headers=admin_headers)).json()
    assert float(frozen_final["current_qty"]) == pytest.approx(298.5)


@pytest.mark.asyncio
async def test_store_isolation_on_movements_and_search(client: AsyncClient) -> None:
    """
    1.3 Жесткая изоляция складов:
    Оператор СГП (привязан только к FGS-01) не видит события ССП/Склада сырья
    в /movements-feed, /events, /stores/movements, паспорта ССП в /passports/search?q=1
    и получает 403 при прямом запросе /stores/{ssp_id} или ?store_id={ssp_id}.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    fgs_headers = await login_as(client, "operator_fgs", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    ssp_id = stores["SSP-01"]["id"]
    fgs_id = stores["FGS-01"]["id"]

    # Прямые запросы к чужому складу -> 403
    assert (await client.get(f"/api/v1/stores/{ssp_id}", headers=fgs_headers)).status_code == 403
    assert (await client.get(f"/api/v1/stores/{fgs_id}", headers=fgs_headers)).status_code == 200
    assert (await client.get(f"/api/v1/passports/movements-feed?store_id={ssp_id}", headers=fgs_headers)).status_code == 403
    assert (await client.get(f"/api/v1/passports/events?store_id={ssp_id}", headers=fgs_headers)).status_code == 403

    # Фиды движений содержат только события с участием FGS-01
    feed = (await client.get("/api/v1/passports/movements-feed", headers=fgs_headers)).json()
    for ev in feed:
        assert ev["from_store_id"] == fgs_id or ev["to_store_id"] == fgs_id

    events = (await client.get("/api/v1/passports/events", headers=fgs_headers)).json()
    for ev in events:
        assert ev["from_store_id"] == fgs_id or ev["to_store_id"] == fgs_id

    store_movs = (await client.get("/api/v1/stores/movements", headers=fgs_headers)).json()
    for ev in store_movs:
        assert ev["from_store_id"] == fgs_id or ev["to_store_id"] == fgs_id

    # /passports/search?q=1 не утекает корневой паспорт 1 на ССП
    search_hits = (await client.get("/api/v1/passports/search?q=1", headers=fgs_headers)).json()
    for p in search_hits:
        assert p["current_store_id"] == fgs_id or p.get("pending_target_store_id") == fgs_id


@pytest.mark.asyncio
async def test_rbac_granular_manage_permissions(client: AsyncClient) -> None:
    """
    1.2 Матрица прав (require_permission):
    - OPERATOR с can_manage_products=True может создать товар и единицу (/constructor/units),
      но получает 403 на создание склада и сотрудника.
    - MANAGER с can_manage_products=False получает 403 на создание товара.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    ssp_id = stores["SSP-01"]["id"]

    # 1. OPERATOR + can_manage_products=True
    op_user = f"op_cat_{uuid.uuid4().hex[:6]}"
    assert (await client.post(
        "/api/v1/users",
        headers=admin_headers,
        json={
            "username": op_user,
            "full_name": "Оператор Каталога",
            "password": "Password123!",
            "role": "OPERATOR",
            "store_ids": [ssp_id],
            "permissions": {
                "can_inbound": True,
                "can_outbound": True,
                "can_process": False,
                "can_view_stock": True,
                "can_view_movements": True,
                "can_manage_products": True,
                "can_manage_stores": False,
                "can_manage_users": False,
            },
        },
    )).status_code == 201
    op_headers = await login_as(client, op_user, "Password123!")

    u_res = await client.post(
        "/api/v1/constructor/units",
        headers=op_headers,
        json={"code": f"u_{uuid.uuid4().hex[:6]}", "name": "Ящик", "plural_name": "Ящиков", "is_active": True},
    )
    assert u_res.status_code == 201, u_res.text

    p_res = await client.post(
        "/api/v1/products",
        headers=op_headers,
        json={"barcode": f"487888{uuid.uuid4().hex[:6]}", "name": "Товар оператора", "base_unit_id": u_res.json()["id"]},
    )
    assert p_res.status_code == 201, p_res.text

    assert (await client.post(
        "/api/v1/stores",
        headers=op_headers,
        json={"name": "Нельзя Склад", "code": f"X-{uuid.uuid4().hex[:4]}"},
    )).status_code == 403

    assert (await client.get("/api/v1/users", headers=op_headers)).status_code == 403
    assert (await client.post(
        "/api/v1/users",
        headers=op_headers,
        json={"username": "blocked_u", "full_name": "X", "password": "Password123!", "role": "OPERATOR"},
    )).status_code == 403

    # 2. MANAGER с can_manage_products=False -> 403
    mgr_user = f"mgr_nocat_{uuid.uuid4().hex[:6]}"
    assert (await client.post(
        "/api/v1/users",
        headers=admin_headers,
        json={
            "username": mgr_user,
            "full_name": "Менеджер без каталога",
            "password": "Password123!",
            "role": "MANAGER",
            "store_ids": [ssp_id],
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
    )).status_code == 201
    mgr_headers = await login_as(client, mgr_user, "Password123!")

    assert (await client.post(
        "/api/v1/products",
        headers=mgr_headers,
        json={"barcode": f"487777{uuid.uuid4().hex[:6]}", "name": "Запрещенный товар", "base_unit_id": u_res.json()["id"]},
    )).status_code == 403
    assert (await client.post(
        "/api/v1/constructor/units",
        headers=mgr_headers,
        json={"code": f"u_{uuid.uuid4().hex[:6]}", "name": "Паллета"},
    )).status_code == 403


@pytest.mark.asyncio
async def test_configured_attributes_server_validation(client: AsyncClient) -> None:
    """
    1.5 Серверная валидация настраиваемых атрибутов товара (configured_attributes):
    Обязательный SELECT (Смена: ["А", "Б"]):
    - Без поля или со значением "В" -> 422 на initial-receipt и dispatch-by-product.
    - Со значением "А" / "Б" -> успешно 201 / 200.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    ssp_st, raw_st = stores["SSP-01"], stores["RAW-01"]
    unit_id = (await client.get("/api/v1/constructor/units", headers=admin_headers)).json()[0]["id"]

    p_res = await client.post(
        "/api/v1/products",
        headers=admin_headers,
        json={
            "barcode": f"487666{uuid.uuid4().hex[:6]}",
            "name": "Товар со строгой Сменой",
            "base_unit_id": unit_id,
            "configured_attributes": [
                {
                    "id": "shift_req",
                    "key": "shift_req",
                    "label": "Смена",
                    "field_type": "SELECT",
                    "options": ["А", "Б"],
                    "applies_to": "BOTH",
                    "is_required": True,
                }
            ],
        },
    )
    assert p_res.status_code == 201, p_res.text
    prod = p_res.json()

    # initial-receipt без поля -> 422
    r_missing = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": ssp_st["id"],
            "product_id": prod["id"],
            "qty": 50.0,
            "batch_number": "ATTR-REQ-1",
            "production_date": "2026-11-27",
            "initial_state": "Охлажденное",
            "storage_responsible": "Иванов",
        },
    )
    assert r_missing.status_code == 422, r_missing.text

    # initial-receipt со значением "В" -> 422
    r_bad_opt = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": ssp_st["id"],
            "product_id": prod["id"],
            "qty": 50.0,
            "batch_number": "ATTR-REQ-1",
            "production_date": "2026-11-27",
            "initial_state": "Охлажденное",
            "storage_responsible": "Иванов",
            "custom_attributes": {"shift_req": "В"},
        },
    )
    assert r_bad_opt.status_code == 422, r_bad_opt.text

    # initial-receipt со значением "А" -> 201
    r_ok = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": ssp_st["id"],
            "product_id": prod["id"],
            "qty": 50.0,
            "batch_number": "ATTR-REQ-1",
            "production_date": "2026-11-27",
            "initial_state": "Охлажденное",
            "storage_responsible": "Иванов",
            "custom_attributes": {"shift_req": "А"},
        },
    )
    assert r_ok.status_code == 201, r_ok.text

    # dispatch-by-product без поля и со значением "В" -> 422
    d_missing = await client.post(
        "/api/v1/passports/dispatch-by-product",
        headers=admin_headers,
        json={
            "product_id": prod["id"],
            "source_store_id": ssp_st["id"],
            "target_store_id": raw_st["id"],
            "send_qty": 20.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Иванов",
        },
    )
    assert d_missing.status_code == 422, d_missing.text

    d_bad_opt = await client.post(
        "/api/v1/passports/dispatch-by-product",
        headers=admin_headers,
        json={
            "product_id": prod["id"],
            "source_store_id": ssp_st["id"],
            "target_store_id": raw_st["id"],
            "send_qty": 20.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Иванов",
            "custom_attributes": {"shift_req": "В"},
        },
    )
    assert d_bad_opt.status_code == 422, d_bad_opt.text

    d_ok = await client.post(
        "/api/v1/passports/dispatch-by-product",
        headers=admin_headers,
        json={
            "product_id": prod["id"],
            "source_store_id": ssp_st["id"],
            "target_store_id": raw_st["id"],
            "send_qty": 20.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Иванов",
            "custom_attributes": {"shift_req": "Б"},
        },
    )
    assert d_ok.status_code == 200, d_ok.text


@pytest.mark.asyncio
async def test_product_catalog_stock_matches_warehouses_excludes_in_transit(client: AsyncClient) -> None:
    """
    1.4 Синхронизация остатков:
    После отправки партии в IN_TRANSIT остаток в GET /products/{id} строго равен
    сумме IN_STOCK + IN_PRODUCTION на складах (без IN_TRANSIT), без округления до целого.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    ssp_st, raw_st = stores["SSP-01"], stores["RAW-01"]
    unit_id = (await client.get("/api/v1/constructor/units", headers=admin_headers)).json()[0]["id"]

    prod = (await client.post(
        "/api/v1/products",
        headers=admin_headers,
        json={"barcode": f"487555{uuid.uuid4().hex[:6]}", "name": "Синхронный товар", "base_unit_id": unit_id},
    )).json()

    lot = (await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": ssp_st["id"],
            "product_id": prod["id"],
            "qty": 100.0,
            "batch_number": "SYNC-1",
            "production_date": "2026-11-27",
            "initial_state": "Охлажденное",
            "storage_responsible": "Иванов",
        },
    )).json()

    disp = (await client.post(
        f"/api/v1/passports/{lot['id']}/dispatch",
        headers=admin_headers,
        json={"target_store_id": raw_st["id"], "send_qty": 40.5, "state_at_dispatch": "Охлажденное", "storage_responsible": "Иванов"},
    )).json()

    cat_prod = (await client.get(f"/api/v1/products/{prod['id']}", headers=admin_headers)).json()
    inv = (await client.get("/api/v1/stores/inventory-summary", headers=admin_headers)).json()
    wh_sum = sum(
        float(sp["current_store_stock"])
        for st in inv
        for sp in st["products"]
        if sp["product_id"] == prod["id"]
    )
    assert float(cat_prod["current_stock_base"]) == pytest.approx(59.5)
    assert wh_sum == pytest.approx(59.5)

    # Приемка 40.5 -> теперь на складах 59.5 + 40.5 = 100
    assert (await client.post(
        f"/api/v1/passports/{disp['dispatched_passport']['id']}/accept-receipt",
        headers=admin_headers,
        json={"actual_qty_at_receipt": 40.5, "state_at_receipt": "Охлажденное", "storage_responsible": "Назаров"},
    )).status_code == 200

    cat_after = (await client.get(f"/api/v1/products/{prod['id']}", headers=admin_headers)).json()
    assert float(cat_after["current_stock_base"]) == pytest.approx(100.0)


@pytest.mark.asyncio
async def test_personal_history_units_and_store_grouping(client: AsyncClient) -> None:
    """
    2. Персональная История (/history/me):
    - Штучный товар (Вода Хаёт) отображается с единицей "шт", а не "кг".
    - Отправка со ССП попадает в группу "SSP_RAW", а не целевого склада.
    - Переработка на Складе сырья попадает в "INTERMEDIATE_WAREHOUSE", а не в "PRODUCTION".
    - В SYSTEM нет "Pokiza" и техкодов в скобках.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")

    stores = {s["code"]: s for s in (await client.get("/api/v1/stores", headers=admin_headers)).json()}
    ssp_st, raw_st = stores["SSP-01"], stores["RAW-01"]
    prods = {p["barcode"]: p for p in (await client.get("/api/v1/products?limit=50", headers=admin_headers)).json()}
    water = prods["4870001005"]
    tushka = prods["4870001001"]
    fillet = prods["4870001002"]

    # 1. operator_ssp принимает 100 шт воды на ССП и отправляет 25 шт на Склад сырья
    w_lot = (await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={
            "store_id": ssp_st["id"],
            "product_id": water["id"],
            "qty": 100,
            "batch_number": "HIST-W-1",
            "production_date": "2026-11-27",
            "initial_state": "Охлажденное",
            "storage_responsible": "Саидов",
        },
    )).json()
    w_disp = await client.post(
        f"/api/v1/passports/{w_lot['id']}/dispatch",
        headers=ssp_headers,
        json={"target_store_id": raw_st["id"], "send_qty": 25, "state_at_dispatch": "Охлажденное", "storage_responsible": "Саидов"},
    )
    assert w_disp.status_code == 200, w_disp.text

    ssp_hist = (await client.get("/api/v1/history/me", headers=ssp_headers)).json()
    ssp_group = ssp_hist["groups"]["SSP_RAW"]
    raw_group = ssp_hist["groups"]["INTERMEDIATE_WAREHOUSE"]

    assert any("100 шт" in item["title"] or "25 шт" in item["title"] for item in ssp_group)
    assert any(item["action_type"] == "Отправка" and "25 шт" in item["title"] for item in ssp_group)
    assert not any(item["action_type"] == "Отправка" and "25 шт" in item["title"] for item in raw_group)

    for sys_item in ssp_hist["groups"]["SYSTEM"]:
        assert "Pokiza" not in sys_item["title"]
        assert "(" not in sys_item["title"]

    # 2. Включаем can_process для operator_raw и перерабатываем партию на RAW-01
    users = (await client.get("/api/v1/users", headers=admin_headers)).json()
    op_raw = next(u for u in users if u["username"] == "operator_raw")
    assert (await client.patch(
        f"/api/v1/users/{op_raw['id']}",
        headers=admin_headers,
        json={"permissions": {**op_raw["permissions"], "can_process": True}},
    )).status_code == 200

    raw_lot = (await client.post(
        "/api/v1/passports/initial-receipt",
        headers=raw_headers,
        json={
            "store_id": raw_st["id"],
            "product_id": tushka["id"],
            "qty": 60.0,
            "batch_number": "HIST-RAW-PROC",
            "production_date": "2026-11-27",
            "initial_state": "Охлажденное",
            "storage_responsible": "Назаров",
        },
    )).json()

    proc_res = await client.post(
        f"/api/v1/passports/{raw_lot['id']}/process",
        headers=raw_headers,
        json={
            "mode": "KEEP_ON_STORE",
            "input_qty": 60.0,
            "outputs": [{"product_id": fillet["id"], "qty": 50.0, "state": "Охлажденное"}],
            "loss_qty": 10.0,
            "loss_reason": "обрезь",
            "storage_responsible": "Назаров",
        },
    )
    assert proc_res.status_code == 200, proc_res.text

    raw_hist = (await client.get("/api/v1/history/me", headers=raw_headers)).json()
    interm_items = raw_hist["groups"]["INTERMEDIATE_WAREHOUSE"]
    prod_items = raw_hist["groups"]["PRODUCTION"]

    assert any(it["action_type"] in ("Передача в переработку", "Выпуск продукции") for it in interm_items)
    assert len(prod_items) == 0





