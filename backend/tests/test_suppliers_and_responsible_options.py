import pytest
from httpx import AsyncClient
from tests.conftest import login_as


@pytest.mark.asyncio
async def test_suppliers_crud_rbac_and_employee_options(client: AsyncClient) -> None:
    admin_headers = await login_as(client, "admin", "Admin123!")
    op_headers = await login_as(client, "operator_ssp", "Operator123!")

    # 1. Seeded suppliers are listed for any authenticated user (including OPERATOR)
    list_op = await client.get("/api/v1/suppliers", headers=op_headers)
    assert list_op.status_code == 200, list_op.text
    seeded_names = [s["name"] for s in list_op.json()]
    assert "Фермерское хозяйство «Бахор»" in seeded_names
    assert "Птицефабрика «Сафо»" in seeded_names

    # 2. Operator cannot create/update/delete suppliers -> 403
    bad_create = await client.post(
        "/api/v1/suppliers",
        headers=op_headers,
        json={"name": "Левый поставщик", "code": "SUP-BAD"},
    )
    assert bad_create.status_code == 403

    # 3. Admin creates, updates, and soft-deactivates a supplier
    create_resp = await client.post(
        "/api/v1/suppliers",
        headers=admin_headers,
        json={
            "name": "Агрокомплекс «Зарафшон»",
            "code": "SUP-99",
            "contact_person": "Рахимов С.",
            "phone": "+992 90 111 22 33",
            "address": "г. Душанбе",
            "notes": "Поставка охлажденной тушки",
            "is_active": True,
        },
    )
    assert create_resp.status_code == 201, create_resp.text
    created = create_resp.json()
    assert created["name"] == "Агрокомплекс «Зарафшон»"
    assert created["code"] == "SUP-99"

    upd_resp = await client.put(
        f"/api/v1/suppliers/{created['id']}",
        headers=admin_headers,
        json={"phone": "+992 90 999 88 77"},
    )
    assert upd_resp.status_code == 200
    assert upd_resp.json()["phone"] == "+992 90 999 88 77"

    del_resp = await client.delete(
        f"/api/v1/suppliers/{created['id']}",
        headers=admin_headers,
    )
    assert del_resp.status_code == 204

    active_after = await client.get("/api/v1/suppliers", headers=op_headers)
    assert all(s["id"] != created["id"] for s in active_after.json())

    all_after = await client.get("/api/v1/suppliers?include_inactive=true", headers=admin_headers)
    match = next(s for s in all_after.json() if s["id"] == created["id"])
    assert match["is_active"] is False

    # 4. Safe employee dropdown endpoint works for OPERATOR while /users stays locked down (403)
    users_locked = await client.get("/api/v1/users", headers=op_headers)
    assert users_locked.status_code == 403

    emp_resp = await client.get("/api/v1/users/responsible-options", headers=op_headers)
    assert emp_resp.status_code == 200, emp_resp.text
    emp_list = emp_resp.json()
    assert len(emp_list) >= 4
    emp_names = [e["full_name"] for e in emp_list]
    assert "Тимур Рахимов" in emp_names
    assert "Алишер Саидов (ССП)" in emp_names
    assert "permissions" not in emp_list[0]
    assert "username" not in emp_list[0]
