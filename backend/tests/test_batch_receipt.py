import pytest
from httpx import AsyncClient
from tests.conftest import login_as


@pytest.mark.asyncio
async def test_initial_receipt_batch_success_and_atomic_rollback(client: AsyncClient) -> None:
    admin_headers = await login_as(client, "admin", "Admin123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    assert stores_resp.status_code == 200
    ssp = next(s for s in stores_resp.json() if s["store_type"] == "SSP_RAW")

    prods_resp = await client.get("/api/v1/products?limit=200", headers=admin_headers)
    assert prods_resp.status_code == 200
    products = prods_resp.json()
    tushka = next(p for p in products if p["name"] == "Тушка")
    water = next(p for p in products if p["base_unit"]["code"] == "pcs")

    # 1. Atomic rollback when one item violates piece-unit integer rule
    bad_batch = await client.post(
        "/api/v1/passports/initial-receipt-batch",
        headers=admin_headers,
        json={
            "store_id": ssp["id"],
            "from_location_name": "Фермерское хозяйство «Бахор»",
            "batch_number": "П-ROLLBACK-01",
            "production_date": "2026-12-01",
            "storage_responsible": "Тимур Рахимов",
            "items": [
                {"product_id": tushka["id"], "qty": 125.5, "state": "Охлажденное"},
                {"product_id": water["id"], "qty": 2.5, "state": "Свежее"},
            ],
        },
    )
    assert bad_batch.status_code == 422, bad_batch.text

    # Confirm item 1 was NOT committed either
    search_after_fail = await client.get(
        f"/api/v1/passports/search-active?store_id={ssp['id']}&q=П-ROLLBACK-01",
        headers=admin_headers,
    )
    assert search_after_fail.status_code == 200
    assert all(p["batch_number"] != "П-ROLLBACK-01" for p in search_after_fail.json())

    # 2. Successful multi-item initial receipt creates sequential passports atomically
    ok_batch = await client.post(
        "/api/v1/passports/initial-receipt-batch",
        headers=admin_headers,
        json={
            "store_id": ssp["id"],
            "from_location_name": "Фермерское хозяйство «Бахор»",
            "batch_number": "П-BATCH-OK",
            "production_date": "2026-12-01",
            "storage_responsible": "Тимур Рахимов",
            "notes": "Машина А123ВС",
            "items": [
                {"product_id": tushka["id"], "qty": 125.5, "state": "Охлажденное"},
                {"product_id": water["id"], "qty": 24, "state": "Свежее"},
            ],
        },
    )
    assert ok_batch.status_code == 201, ok_batch.text
    data = ok_batch.json()
    assert data["total_items"] == 2
    assert len(data["received_passports"]) == 2
    codes = [p["passport_code"] for p in data["received_passports"]]
    assert len(set(codes)) == 2
    assert data["received_passports"][0]["batch_number"] == "П-BATCH-OK"
    assert float(data["received_passports"][0]["current_qty"]) == pytest.approx(125.5)
    assert float(data["received_passports"][1]["current_qty"]) == pytest.approx(24.0)


@pytest.mark.asyncio
async def test_accept_receipt_batch_accepts_multiple_incoming_passports(
    client: AsyncClient,
) -> None:
    admin_headers = await login_as(client, "admin", "Admin123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    assert stores_resp.status_code == 200
    stores = stores_resp.json()
    ssp = next(s for s in stores if s["store_type"] == "SSP_RAW")
    raw_store = next(s for s in stores if s["store_type"] == "INTERMEDIATE_WAREHOUSE")

    prods_resp = await client.get("/api/v1/products?limit=200", headers=admin_headers)
    tushka = next(p for p in prods_resp.json() if p["name"] == "Тушка")
    water = next(p for p in prods_resp.json() if p["base_unit"]["code"] == "pcs")

    # Receive two fresh batches on SSP first
    rec = await client.post(
        "/api/v1/passports/initial-receipt-batch",
        headers=admin_headers,
        json={
            "store_id": ssp["id"],
            "from_location_name": "Птицефабрика «Сафо»",
            "batch_number": "П-MULTI-SEND",
            "production_date": "2026-12-01",
            "storage_responsible": "Тимур Рахимов",
            "items": [
                {"product_id": tushka["id"], "qty": 80, "state": "Охлажденное"},
                {"product_id": water["id"], "qty": 10, "state": "Свежее"},
            ],
        },
    )
    assert rec.status_code == 201, rec.text
    p1, p2 = rec.json()["received_passports"]

    # Send both independently to raw_store
    for pid, qty in [(p1["id"], 80), (p2["id"], 10)]:
        d = await client.post(
            f"/api/v1/passports/{pid}/dispatch",
            headers=admin_headers,
            json={
                "target_store_id": raw_store["id"],
                "state_at_dispatch": "Охлажденное",
                "send_qty": qty,
                "storage_responsible": "Тимур Рахимов",
            },
        )
        assert d.status_code == 200, d.text

    # Accept both in ONE atomic request
    accept_resp = await client.post(
        "/api/v1/passports/accept-receipt-batch",
        headers=admin_headers,
        json={
            "storage_responsible": "Алишер Саидов",
            "notes": "Приемка двух позиций разом",
            "items": [
                {
                    "passport_id": p1["id"],
                    "actual_qty_at_receipt": 79.5,
                    "state_at_receipt": "Заморозка",
                },
                {
                    "passport_id": p2["id"],
                    "actual_qty_at_receipt": 10,
                    "state_at_receipt": "Охлажденное",
                },
            ],
        },
    )
    assert accept_resp.status_code == 200, accept_resp.text
    res_data = accept_resp.json()
    assert res_data["accepted_count"] == 2
    by_id = {p["id"]: p for p in res_data["accepted_passports"]}
    assert by_id[p1["id"]]["status"] == "IN_STOCK"
    assert by_id[p1["id"]]["current_state"] == "Заморозка"
    assert float(by_id[p1["id"]]["current_qty"]) == pytest.approx(79.5)
    assert by_id[p2["id"]]["status"] == "IN_STOCK"
    assert float(by_id[p2["id"]]["current_qty"]) == pytest.approx(10.0)


@pytest.mark.asyncio
async def test_check_batch_number_exists_case_insensitive_and_store_safe(
    client: AsyncClient,
) -> None:
    admin_headers = await login_as(client, "admin", "Admin123!")
    op_boning_headers = await login_as(client, "operator_prod", "Operator123!")

    # 1. Non-existent batch number returns exists=False
    empty_check = await client.get(
        "/api/v1/passports/check-batch-number?batch_number=Ф-НОВАЯ-999",
        headers=admin_headers,
    )
    assert empty_check.status_code == 200, empty_check.text
    assert empty_check.json()["exists"] is False
    assert empty_check.json()["exact_matches_count"] == 0

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    ssp = next(s for s in stores_resp.json() if s["store_type"] == "SSP_RAW")
    prods_resp = await client.get("/api/v1/products?limit=200", headers=admin_headers)
    tushka = next(p for p in prods_resp.json() if p["name"] == "Тушка")

    # 2. Create receipt with invoice Ф00121 on SSP
    rec = await client.post(
        "/api/v1/passports/initial-receipt-batch",
        headers=admin_headers,
        json={
            "store_id": ssp["id"],
            "from_location_name": "Фермерское хозяйство «Бахор»",
            "batch_number": "Ф00121",
            "production_date": "2026-12-01",
            "storage_responsible": "Тимур Рахимов",
            "items": [{"product_id": tushka["id"], "qty": 45, "state": "Охлажденное"}],
        },
    )
    assert rec.status_code == 201, rec.text

    # 3. Exact and case-insensitive Cyrillic match returns exists=True
    check_exact = await client.get(
        "/api/v1/passports/check-batch-number?batch_number=Ф00121",
        headers=admin_headers,
    )
    assert check_exact.status_code == 200
    d_exact = check_exact.json()
    assert d_exact["exists"] is True
    assert d_exact["exact_matches_count"] >= 1
    assert "Тушка" in d_exact["products"]

    check_lower = await client.get(
        "/api/v1/passports/check-batch-number?batch_number=%20%D1%8400121%20",
        headers=admin_headers,
    )
    assert check_lower.status_code == 200
    assert check_lower.json()["exists"] is True

    # 4. Operator without access to SSP knows exists=True but does not see unauthorized store/products details
    check_isolated = await client.get(
        "/api/v1/passports/check-batch-number?batch_number=Ф00121",
        headers=op_boning_headers,
    )
    assert check_isolated.status_code == 200
    d_iso = check_isolated.json()
    assert d_iso["exists"] is True
    assert d_iso["stores"] == []
    assert d_iso["products"] == []
    assert d_iso["latest_production_date"] is None


@pytest.mark.asyncio
async def test_waybill_passport_endpoint_and_store_isolation(client: AsyncClient) -> None:
    admin_headers = await login_as(client, "admin", "Admin123!")
    op_prod_headers = await login_as(client, "operator_prod", "Operator123!")

    stores_resp = await client.get("/api/v1/stores", headers=admin_headers)
    ssp = next(s for s in stores_resp.json() if s["store_type"] == "SSP_RAW")
    prods_resp = await client.get("/api/v1/products?limit=200", headers=admin_headers)
    tushka = next(p for p in prods_resp.json() if p["name"] == "Тушка")
    water = next(p for p in prods_resp.json() if p["base_unit"]["code"] == "pcs")

    rec = await client.post(
        "/api/v1/passports/initial-receipt-batch",
        headers=admin_headers,
        json={
            "store_id": ssp["id"],
            "from_location_name": "Птицефабрика «Сафо»",
            "batch_number": "Ф-WB-777",
            "production_date": "2026-12-01",
            "storage_responsible": "Тимур Рахимов",
            "items": [
                {"product_id": tushka["id"], "qty": 60, "state": "Охлажденное"},
                {"product_id": water["id"], "qty": 12, "state": "Свежее"},
            ],
        },
    )
    assert rec.status_code == 201, rec.text

    wb_resp = await client.get(
        "/api/v1/passports/waybill-passport?batch_number=DOC:%D1%84-wb-777",
        headers=admin_headers,
    )
    assert wb_resp.status_code == 200, wb_resp.text
    wb = wb_resp.json()
    assert wb["batch_number"] == "Ф-WB-777"
    assert wb["qr_payload"] == "DOC:Ф-WB-777"
    assert wb["total_passports"] == 2
    assert wb["active_passports"] == 2
    assert "Птицефабрика «Сафо»" in wb["suppliers"]
    assert float(wb["totals_by_unit"]["кг"]) == pytest.approx(60.0)
    assert float(wb["totals_by_unit"]["шт"]) == pytest.approx(12.0)
    assert len(wb["events"]) == 2

    # Operator without access to SSP gets 404
    wb_iso = await client.get(
        "/api/v1/passports/waybill-passport?batch_number=Ф-WB-777",
        headers=op_prod_headers,
    )
    assert wb_iso.status_code == 404
