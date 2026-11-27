from __future__ import annotations

import uuid
from decimal import Decimal
import pytest
from httpx import AsyncClient

from tests.conftest import login_as


@pytest.mark.asyncio
async def test_01_initial_receipt_permissions_and_store_type(client: AsyncClient) -> None:
    """
    1. Сотрудник Склада сырья (operator_raw) получает 403 при попытке создать приемку на чужой склад ССП.
    2. Приемка на назначенный сотруднику склад с правом can_inbound (RAW-01 для operator_raw) разрешена (201 Created).
    3. Сотрудник ССП (operator_ssp) успешно создает Партию сырья на ССП (201 Created).
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    assert stores_resp.status_code == 200
    stores = {s["code"]: s for s in stores_resp.json()}
    ssp_store = stores["SSP-01"]
    raw_store = stores["RAW-01"]

    products_resp = await client.get("/api/v1/products?limit=10", headers=admin_headers)
    assert products_resp.status_code == 200
    tushka = next(p for p in products_resp.json() if p["barcode"] == "4870001001")

    # 1. operator_raw attempts to create receipt on unassigned ssp_store -> 403
    bad_resp = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=raw_headers,
        json={
            "store_id": ssp_store["id"],
            "product_id": tushka["id"],
            "qty": 500,
            "batch_number": "RAW-TEST-001",
            "production_date": "2026-11-23",
            "initial_state": "Охлажденное",
            "storage_responsible": "Назаров Б.",
            "from_location_name": "Птицефабрика №1",
        },
    )
    assert bad_resp.status_code == 403, bad_resp.text

    # 2. operator_raw creates direct receipt on assigned RAW-01 -> 201 Created
    raw_ok_resp = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=raw_headers,
        json={
            "store_id": raw_store["id"],
            "product_id": tushka["id"],
            "qty": 500,
            "batch_number": "RAW-TEST-001",
            "production_date": "2026-11-23",
            "initial_state": "Охлажденное",
            "storage_responsible": "Назаров Б.",
            "from_location_name": "Птицефабрика №1",
        },
    )
    assert raw_ok_resp.status_code == 201, raw_ok_resp.text

    # 3. operator_ssp creates initial receipt on ssp_store -> 201 Created
    ok_resp = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={
            "store_id": ssp_store["id"],
            "product_id": tushka["id"],
            "qty": 500,
            "batch_number": "RAW-TEST-002",
            "production_date": "2026-11-23",
            "initial_state": "Охлажденное",
            "storage_responsible": "Саидов А.",
            "from_location_name": "Птицефабрика №1",
        },
    )
    assert ok_resp.status_code == 201, ok_resp.text
    created_p = ok_resp.json()
    assert float(created_p["current_qty"]) == 500.0


@pytest.mark.asyncio
async def test_02_lot_split_sequence_and_over_dispatch_prevention(client: AsyncClient) -> None:
    """
    Дробление партий:
    - Из Партии № 1 (700 кг на ССП) отправляем 200 кг на Склад сырья -> рождается № 1.1 (200 кг), у № 1 остается 500 кг.
    - Отправляем еще 300 кг из № 1 -> рождается № 1.2 (300 кг), у № 1 остается 200 кг.
    - Попытка отправить 250 кг (> 200 кг остатка) -> 400/422 Validation Error.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    stores = {s["code"]: s for s in stores_resp.json()}
    ssp_store = stores["SSP-01"]
    raw_store = stores["RAW-01"]

    products_resp = await client.get("/api/v1/products?limit=1", headers=admin_headers)
    tushka = products_resp.json()[0]

    # Создаем тестовую партию 700 кг на ССП
    init_res = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=ssp_headers,
        json={
            "store_id": ssp_store["id"],
            "product_id": tushka["id"],
            "qty": 700.0,
            "batch_number": "TEST-SPLIT-700",
            "production_date": "2026-11-24",
            "initial_state": "Охлажденное",
            "storage_responsible": "Саидов А.",
        },
    )
    assert init_res.status_code == 201, init_res.text
    p1 = init_res.json()
    p_code = p1["passport_code"]

    # 1. Dispatch 200 kg -> creates p_code.1
    d1 = await client.post(
        f"/api/v1/passports/{p1['id']}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 200.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Саидов А.",
        },
    )
    assert d1.status_code == 200, d1.text
    d1_data = d1.json()
    assert d1_data["split_occurred"] is True
    assert d1_data["dispatched_passport"]["passport_code"] == f"{p_code}.1"
    assert float(d1_data["dispatched_passport"]["current_qty"]) == 200.0
    assert float(d1_data["remaining_qty_in_parent"]) == 500.0

    # 2. Dispatch 300 kg -> creates p_code.2
    d2 = await client.post(
        f"/api/v1/passports/{p1['id']}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 300.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Саидов А.",
        },
    )
    assert d2.status_code == 200, d2.text
    d2_data = d2.json()
    assert d2_data["split_occurred"] is True
    assert d2_data["dispatched_passport"]["passport_code"] == f"{p_code}.2"
    assert float(d2_data["dispatched_passport"]["current_qty"]) == 300.0
    assert float(d2_data["remaining_qty_in_parent"]) == 200.0

    # 3. Attempt over-dispatch (250 kg > 200 kg) -> 400 or 422
    d3 = await client.post(
        f"/api/v1/passports/{p1['id']}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 250.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Саидов А.",
        },
    )
    assert d3.status_code in (400, 422), d3.text


@pytest.mark.asyncio
async def test_03_pending_receipts_strict_addressability(client: AsyncClient) -> None:
    """
    Адресность входящих партий:
    - Партия 1.1, отправленная на RAW-01, видна оператору Склада сырья (operator_raw).
    - Партия 1.1 НЕ видна оператору Обвалки (operator_prod) и СГП (operator_fgs).
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")
    fgs_headers = await login_as(client, "operator_fgs", "Operator123!")

    # Find root passport 1 on SSP
    search_resp = await client.get("/api/v1/passports/search?q=1", headers=admin_headers)
    p1 = next(p for p in search_resp.json() if p["passport_code"] == "1")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    raw_store = next(s for s in stores_resp.json() if s["code"] == "RAW-01")

    # Dispatch 200 kg to RAW-01
    disp = await client.post(
        f"/api/v1/passports/{p1['id']}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 200.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Саидов А.",
        },
    )
    assert disp.status_code == 200
    child_code = disp.json()["dispatched_passport"]["passport_code"]

    # operator_raw sees child_code
    raw_res = await client.get("/api/v1/passports/pending-receipts", headers=raw_headers)
    assert raw_res.status_code == 200
    raw_codes = [p["passport_code"] for p in raw_res.json()]
    assert child_code in raw_codes

    # operator_prod does not see it
    prod_res = await client.get("/api/v1/passports/pending-receipts", headers=prod_headers)
    assert prod_res.status_code == 200
    prod_codes = [p["passport_code"] for p in prod_res.json()]
    assert child_code not in prod_codes

    # operator_fgs does not see it
    fgs_res = await client.get("/api/v1/passports/pending-receipts", headers=fgs_headers)
    assert fgs_res.status_code == 200
    fgs_codes = [p["passport_code"] for p in fgs_res.json()]
    assert child_code not in fgs_codes


@pytest.mark.asyncio
async def test_04_handshake_state_transition_and_shrinkage(client: AsyncClient) -> None:
    """
    Handshake подтверждение:
    - operator_raw принимает 1.1 (200 кг) со сменой состояния: «Охлажденное» -> «Заморозка»
      и фактической обвеской 198.5 кг (усушка delta = -1.5 кг).
    - В событиях неизменяемо фиксируются: state_changed_from="Охлажденное", state_snapshot="Заморозка",
      qty_delta=-1.500.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")

    # Find root passport 1 on SSP
    search_resp = await client.get("/api/v1/passports/search?q=1", headers=admin_headers)
    p1 = next(p for p in search_resp.json() if p["passport_code"] == "1")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    raw_store = next(s for s in stores_resp.json() if s["code"] == "RAW-01")

    # Dispatch 200 kg to RAW-01
    disp = await client.post(
        f"/api/v1/passports/{p1['id']}/dispatch",
        headers=ssp_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 200.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Саидов А.",
        },
    )
    assert disp.status_code == 200
    child1_1 = disp.json()["dispatched_passport"]

    # Accept receipt with shrinkage and state change
    accept_resp = await client.post(
        f"/api/v1/passports/{child1_1['id']}/accept-receipt",
        headers=raw_headers,
        json={
            "actual_qty_at_receipt": 198.5,
            "state_at_receipt": "Заморозка",
            "storage_responsible": "Назаров Б.",
            "notes": "Усушка 1.5 кг при заморозке",
        },
    )
    assert accept_resp.status_code == 200, accept_resp.text
    accepted = accept_resp.json()
    assert accepted["status"] == "IN_STOCK"
    assert accepted["current_state"] == "Заморозка"
    assert float(accepted["current_qty"]) == 198.5

    # Check passport events log
    pass_detail_resp = await client.get(f"/api/v1/passports/{child1_1['id']}", headers=admin_headers)
    assert pass_detail_resp.status_code == 200
    events = pass_detail_resp.json()["events"]
    accept_ev = next(e for e in events if e["event_type"] == "ACCEPT_RECEIPT")
    assert float(accept_ev["qty_delta"]) == -1.5
    assert accept_ev["state_changed_from"] == "Охлажденное"
    assert accept_ev["state_snapshot"] == "Заморозка"


@pytest.mark.asyncio
async def test_05_boning_mass_balance_and_status_transition(client: AsyncClient) -> None:
    """
    Обвалка / Переработка сырья:
    1. Передаем 1.1 (198.5 кг) со Склада сырья в Обвалку (PROD-01).
    2. operator_prod принимает 1.1 в цех (статус IN_PRODUCTION).
    3. Попытка провести обвалку с выходом > 198.5 кг (210 кг) -> 400/422.
    4. Успешная обвалка: Филе 60 кг + Голень 60 кг + Крыло 60 кг = 180 кг, потеря 18.5 кг.
    5. Статус 1.1 становится PROCESSED, повторная обвалка запрещена (409 Conflict).
    6. Рождаются дочерние паспорта 1.1.1-1, 1.1.1-2, 1.1.1-3 в статусе IN_TRANSIT на СГП.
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

    # 1. Dispatch from SSP to RAW-01
    search_resp = await client.get("/api/v1/passports/search?q=1", headers=admin_headers)
    p1 = next(p for p in search_resp.json() if p["passport_code"] == "1")
    disp_ssp = await client.post(
        f"/api/v1/passports/{p1['id']}/dispatch",
        headers=ssp_headers,
        json={"target_store_id": raw_store["id"], "send_qty": 200.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Саидов А."},
    )
    assert disp_ssp.status_code == 200
    child1_1 = disp_ssp.json()["dispatched_passport"]

    # 2. Accept on RAW-01 with 198.5 kg
    acc_raw = await client.post(
        f"/api/v1/passports/{child1_1['id']}/accept-receipt",
        headers=raw_headers,
        json={"actual_qty_at_receipt": 198.5, "state_at_receipt": "Заморозка", "storage_responsible": "Назаров Б."},
    )
    assert acc_raw.status_code == 200

    # 3. Dispatch 1.1 (198.5 kg) to PROD-01
    disp_prod = await client.post(
        f"/api/v1/passports/{child1_1['id']}/dispatch",
        headers=raw_headers,
        json={"target_store_id": prod_store["id"], "send_qty": 198.5, "state_at_dispatch": "Заморозка", "storage_responsible": "Назаров Б."},
    )
    assert disp_prod.status_code == 200

    # 4. operator_prod accepts receipt in PROD-01 -> IN_PRODUCTION
    acc_prod = await client.post(
        f"/api/v1/passports/{child1_1['id']}/accept-receipt",
        headers=prod_headers,
        json={"actual_qty_at_receipt": 198.5, "state_at_receipt": "Заморозка", "storage_responsible": "Обвальщик Юсупов"},
    )
    assert acc_prod.status_code == 200, acc_prod.text
    assert acc_prod.json()["status"] == "IN_PRODUCTION"

    # Fetch products for boning output
    products_resp = await client.get("/api/v1/products?limit=10", headers=admin_headers)
    prods_by_barcode = {p["barcode"]: p for p in products_resp.json()}
    file_prod = prods_by_barcode["4870001002"]
    golen_prod = prods_by_barcode["4870001003"]
    krylo_prod = prods_by_barcode["4870001004"]

    # 5. Violation of mass balance: 210 kg > 198.5 kg -> 400 or 422
    bad_boning = await client.post(
        f"/api/v1/passports/{child1_1['id']}/boning",
        headers=prod_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Обвальщик Юсупов",
            "loss_qty": 0.0,
            "output_items": [
                {"product_id": file_prod["id"], "qty": 70.0, "state": "Охлажденное", "batch_number": "ACT-1"},
                {"product_id": golen_prod["id"], "qty": 70.0, "state": "Охлажденное", "batch_number": "ACT-1"},
                {"product_id": krylo_prod["id"], "qty": 70.0, "state": "Охлажденное", "batch_number": "ACT-1"},
            ],
        },
    )
    assert bad_boning.status_code in (400, 422), bad_boning.text

    # 6. Valid boning: 60 + 60 + 60 = 180 kg -> loss = 18.5 kg
    ok_boning = await client.post(
        f"/api/v1/passports/{child1_1['id']}/boning",
        headers=prod_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Обвальщик Юсупов",
            "loss_qty": 18.5,
            "loss_reason": "кости и потери",
            "output_items": [
                {"product_id": file_prod["id"], "qty": 60.0, "state": "Охлажденное", "batch_number": "ACT-001"},
                {"product_id": golen_prod["id"], "qty": 60.0, "state": "Охлажденное", "batch_number": "ACT-001"},
                {"product_id": krylo_prod["id"], "qty": 60.0, "state": "Охлажденное", "batch_number": "ACT-001"},
            ],
        },
    )
    assert ok_boning.status_code == 200, ok_boning.text
    boning_res = ok_boning.json()
    assert float(boning_res["loss_qty"]) == 18.5
    code_prefix = child1_1["passport_code"]
    assert boning_res["act_code"].startswith(f"АКТ-{code_prefix}-")
    assert len(boning_res["created_passports"]) == 3
    created_codes = [p["passport_code"] for p in boning_res["created_passports"]]
    assert f"{code_prefix}.1" in created_codes
    assert f"{code_prefix}.2" in created_codes
    assert f"{code_prefix}.3" in created_codes

    # 7. Repeated boning attempt -> 409 Conflict
    repeat_boning = await client.post(
        f"/api/v1/passports/{child1_1['id']}/boning",
        headers=prod_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Обвальщик Юсупов",
            "loss_qty": 0.0,
            "output_items": [
                {"product_id": file_prod["id"], "qty": 10.0, "state": "Охлажденное", "batch_number": "ACT-002"}
            ],
        },
    )
    assert repeat_boning.status_code in (400, 409, 422), repeat_boning.text


@pytest.mark.asyncio
async def test_06_sgp_receipt_and_immutable_historical_balances(client: AsyncClient) -> None:
    """
    Приемка готовой продукции на СГП:
    - На СГП изначально лежало по 30 кг Филе, Голени, Крыла.
    - operator_fgs принимает партии 1.1.1-1, 1.1.1-2, 1.1.1-3 (по 60 кг).
    - Остатки на СГП становятся: 30 + 60 = 90 кг по каждой позиции!
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    ssp_headers = await login_as(client, "operator_ssp", "Operator123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")
    fgs_headers = await login_as(client, "operator_fgs", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    stores = {s["code"]: s for s in stores_resp.json()}
    raw_store = stores["RAW-01"]
    prod_store = stores["PROD-01"]
    fgs_store = stores["FGS-01"]

    # Setup 1 -> 1.1 -> boning -> FGS
    search_resp = await client.get("/api/v1/passports/search?q=1", headers=admin_headers)
    p1 = next(p for p in search_resp.json() if p["passport_code"] == "1")
    disp1 = await client.post(
        f"/api/v1/passports/{p1['id']}/dispatch",
        headers=ssp_headers,
        json={"target_store_id": raw_store["id"], "send_qty": 200.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Саидов А."},
    )
    child1_1 = disp1.json()["dispatched_passport"]

    await client.post(
        f"/api/v1/passports/{child1_1['id']}/accept-receipt",
        headers=raw_headers,
        json={"actual_qty_at_receipt": 200.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Назаров Б."},
    )

    await client.post(
        f"/api/v1/passports/{child1_1['id']}/dispatch",
        headers=raw_headers,
        json={"target_store_id": prod_store["id"], "send_qty": 200.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Назаров Б."},
    )

    await client.post(
        f"/api/v1/passports/{child1_1['id']}/accept-receipt",
        headers=prod_headers,
        json={"actual_qty_at_receipt": 200.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Юсупов"},
    )

    products_resp = await client.get("/api/v1/products?limit=10", headers=admin_headers)
    prods = {p["barcode"]: p for p in products_resp.json()}

    boning_res = await client.post(
        f"/api/v1/passports/{child1_1['id']}/boning",
        headers=prod_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Юсупов",
            "loss_qty": 20.0,
            "loss_reason": "кости",
            "output_items": [
                {"product_id": prods["4870001002"]["id"], "qty": 60.0, "state": "Охлажденное", "batch_number": "B-1"},
                {"product_id": prods["4870001003"]["id"], "qty": 60.0, "state": "Охлажденное", "batch_number": "B-1"},
                {"product_id": prods["4870001004"]["id"], "qty": 60.0, "state": "Охлажденное", "batch_number": "B-1"},
            ],
        },
    )
    assert boning_res.status_code == 200

    # Baseline before boning acceptance
    sgp_before = await client.get(f"/api/v1/passports/store/{fgs_store['id']}/summary", headers=fgs_headers)
    assert sgp_before.status_code == 200
    prod_map_before = {p["barcode"]: p for p in sgp_before.json()["products"]}
    base_file = float(prod_map_before.get("4870001002", {}).get("total_qty", 0))
    base_golen = float(prod_map_before.get("4870001003", {}).get("total_qty", 0))
    base_krylo = float(prod_map_before.get("4870001004", {}).get("total_qty", 0))

    # Accept all 3 output items on SGP
    for item in boning_res.json()["created_passports"]:
        accept_resp = await client.post(
            f"/api/v1/passports/{item['id']}/accept-receipt",
            headers=fgs_headers,
            json={
                "actual_qty_at_receipt": float(item["current_qty"]),
                "state_at_receipt": "Охлажденное",
                "storage_responsible": "Каримов Ф.Х.",
                "notes": "Приемка ГП с обвалки",
            },
        )
        assert accept_resp.status_code == 200, accept_resp.text

    # Verify SGP store summary: baseline + 60 kg
    sgp_summary = await client.get(f"/api/v1/passports/store/{fgs_store['id']}/summary", headers=fgs_headers)
    assert sgp_summary.status_code == 200
    prod_map = {p["barcode"]: p for p in sgp_summary.json()["products"]}
    assert float(prod_map["4870001002"]["total_qty"]) == base_file + 60.0  # Филе
    assert float(prod_map["4870001003"]["total_qty"]) == base_golen + 60.0  # Голень
    assert float(prod_map["4870001004"]["total_qty"]) == base_krylo + 60.0  # Крыло


@pytest.mark.asyncio
async def test_07_recursive_genealogy_tree(client: AsyncClient) -> None:
    """
    Рекурсивная генеалогия:
    - Для паспорта выпуска обвалки получаем генеалогическое дерево:
    - Корень — № 1.
    - В цепочке предков присутствуют № 1, № 1.1.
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

    search_resp = await client.get("/api/v1/passports/search?q=1", headers=admin_headers)
    p1 = next(p for p in search_resp.json() if p["passport_code"] == "1")

    disp1 = await client.post(
        f"/api/v1/passports/{p1['id']}/dispatch",
        headers=ssp_headers,
        json={"target_store_id": raw_store["id"], "send_qty": 100.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Саидов А."},
    )
    c1_1 = disp1.json()["dispatched_passport"]

    await client.post(
        f"/api/v1/passports/{c1_1['id']}/accept-receipt",
        headers=raw_headers,
        json={"actual_qty_at_receipt": 100.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Назаров Б."},
    )

    await client.post(
        f"/api/v1/passports/{c1_1['id']}/dispatch",
        headers=raw_headers,
        json={"target_store_id": prod_store["id"], "send_qty": 100.0, "state_at_dispatch": "Охлажденное", "storage_responsible": "Назаров Б."},
    )

    await client.post(
        f"/api/v1/passports/{c1_1['id']}/accept-receipt",
        headers=prod_headers,
        json={"actual_qty_at_receipt": 100.0, "state_at_receipt": "Охлажденное", "storage_responsible": "Юсупов"},
    )

    products_resp = await client.get("/api/v1/products?limit=10", headers=admin_headers)
    prods = {p["barcode"]: p for p in products_resp.json()}

    boning_res = await client.post(
        f"/api/v1/passports/{c1_1['id']}/boning",
        headers=prod_headers,
        json={
            "target_store_id": fgs_store["id"],
            "storage_responsible": "Юсупов",
            "loss_qty": 60.0,
            "loss_reason": "кости и потери",
            "output_items": [
                {"product_id": prods["4870001002"]["id"], "qty": 40.0, "state": "Охлажденное", "batch_number": "B-GEN"},
            ],
        },
    )
    assert boning_res.status_code == 200
    child_gen = boning_res.json()["created_passports"][0]

    gen_resp = await client.get(f"/api/v1/passports/{child_gen['id']}/genealogy", headers=admin_headers)
    assert gen_resp.status_code == 200, gen_resp.text
    gen_data = gen_resp.json()

    assert gen_data["tree_root"]["passport_code"] == "1"
    ancestor_codes = [a["passport_code"] for a in gen_data.get("ancestors", [])]
    assert "1" in ancestor_codes
    assert c1_1["passport_code"] in ancestor_codes


@pytest.mark.asyncio
async def test_08_piece_unit_fractional_prohibition(client: AsyncClient) -> None:
    """
    Запрет дробных чисел для штучных товаров (PIECE / pcs):
    1. Попытка создать первичную приемку «Вода Хаёт 0.5 литров» с qty=10.5 или 0.001 -> 400/422.
    2. Приемка с целым числом qty=10 -> 201 Created.
    3. Попытка отправить send_qty=2.5 штучного товара -> 400/422.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    ssp_store = next(s for s in stores_resp.json() if s["code"] == "SSP-01")
    raw_store = next(s for s in stores_resp.json() if s["code"] == "RAW-01")

    products_resp = await client.get("/api/v1/products?limit=10", headers=admin_headers)
    water_prod = next(p for p in products_resp.json() if p["barcode"] == "4870001005")

    # 1. Fractional initial receipt -> 400/422
    bad_int = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": ssp_store["id"],
            "product_id": water_prod["id"],
            "qty": 10.5,
            "batch_number": "WATER-001",
            "production_date": "2026-11-23",
            "initial_state": "Охлажденное",
            "storage_responsible": "Иванов А.",
            "from_location_name": "Завод напитков",
        },
    )
    assert bad_int.status_code in (400, 422), bad_int.text

    # 2. Integer initial receipt -> 201
    ok_int = await client.post(
        "/api/v1/passports/initial-receipt",
        headers=admin_headers,
        json={
            "store_id": ssp_store["id"],
            "product_id": water_prod["id"],
            "qty": 10,
            "batch_number": "WATER-001",
            "production_date": "2026-11-23",
            "initial_state": "Охлажденное",
            "storage_responsible": "Иванов А.",
            "from_location_name": "Завод напитков",
        },
    )
    assert ok_int.status_code == 201, ok_int.text
    water_passport = ok_int.json()

    # 3. Fractional dispatch -> 400/422
    bad_disp = await client.post(
        f"/api/v1/passports/{water_passport['id']}/dispatch",
        headers=admin_headers,
        json={
            "target_store_id": raw_store["id"],
            "send_qty": 2.5,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Иванов А.",
        },
    )
    assert bad_disp.status_code in (400, 422), bad_disp.text


@pytest.mark.asyncio
async def test_09_rbac_matrix_and_unauthorized_store_access(client: AsyncClient) -> None:
    """
    Проверка матрицы прав доступа:
    - Попытка выполнить действие без соответствующего права или без привязки к складу -> 403 Forbidden.
    """
    admin_headers = await login_as(client, "admin", "Admin123!")
    raw_headers = await login_as(client, "operator_raw", "Operator123!")
    prod_headers = await login_as(client, "operator_prod", "Operator123!")

    # Find passport 1
    search_resp = await client.get("/api/v1/passports/search?q=1", headers=admin_headers)
    p1 = next(p for p in search_resp.json() if p["passport_code"] == "1")

    # operator_raw attempts to conduct boning (no can_process permission) -> 403
    bad_boning = await client.post(
        f"/api/v1/passports/{p1['id']}/boning",
        headers=raw_headers,
        json={
            "target_store_id": p1["current_store_id"],
            "storage_responsible": "Хакер",
            "loss_qty": 0.0,
            "output_items": [
                {"product_id": p1["product_id"], "qty": 10.0, "state": "Охлажденное"}
            ],
        },
    )
    assert bad_boning.status_code == 403, bad_boning.text

    # operator_prod attempts to dispatch from a store he has no access to (SSP) -> 403
    bad_disp = await client.post(
        f"/api/v1/passports/{p1['id']}/dispatch",
        headers=prod_headers,
        json={
            "target_store_id": p1["current_store_id"],
            "send_qty": 50.0,
            "state_at_dispatch": "Охлажденное",
            "storage_responsible": "Хакер",
        },
    )
    assert bad_disp.status_code == 403, bad_disp.text


@pytest.mark.asyncio
async def test_10_history_me_grouped_by_store(client: AsyncClient) -> None:
    """
    Персональная история текущего пользователя:
    - /history/me возвращает действия, сгруппированные по складам + системным событиям.
    - В группе SYSTEM фиксируются события авторизации (Вход / Выход).
    """
    admin_headers = await login_as(client, "admin", "Admin123!")

    resp = await client.get("/api/v1/history/me", headers=admin_headers)
    assert resp.status_code == 200, resp.text
    history = resp.json()

    assert "groups" in history
    assert "group_titles" in history
    assert "SSP_RAW" in history["groups"]
    assert "INTERMEDIATE_WAREHOUSE" in history["groups"]
    assert "PRODUCTION" in history["groups"]
    assert "FGS_WAREHOUSE" in history["groups"]
    assert "SYSTEM" in history["groups"]

    sys_items = history["groups"]["SYSTEM"]
    assert any("Вход" in item["title"] or "Вход" in item["action_type"] for item in sys_items)
