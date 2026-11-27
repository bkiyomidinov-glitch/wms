import pytest
from httpx import AsyncClient

from tests.conftest import login_as


@pytest.mark.asyncio
async def test_login_all_seeded_roles_and_refresh(client: AsyncClient) -> None:
    for username, password, expected_role in [
        ("admin", "Admin123!", "SUPER_ADMIN"),
        ("director", "Director123!", "DIRECTOR"),
        ("manager", "Manager123!", "MANAGER"),
        ("operator", "Operator123!", "OPERATOR"),
    ]:
        resp = await client.post(
            "/api/v1/auth/login",
            json={"username": username, "password": password},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["user"]["role"] == expected_role
        assert body["access_token"]
        assert body["refresh_token"]

        refresh_resp = await client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": body["refresh_token"]},
        )
        assert refresh_resp.status_code == 200
        assert refresh_resp.json()["access_token"]


@pytest.mark.asyncio
async def test_rbac_hierarchy_user_creation_and_audit_access(client: AsyncClient) -> None:
    op_headers = await login_as(client, "operator", "Operator123!")
    mgr_headers = await login_as(client, "manager", "Manager123!")
    admin_headers = await login_as(client, "admin", "Admin123!")

    # Operator cannot list users or audit logs or create constructor units
    assert (await client.get("/api/v1/users", headers=op_headers)).status_code == 403
    assert (await client.get("/api/v1/audit-logs", headers=op_headers)).status_code == 403
    assert (
        await client.post(
            "/api/v1/constructor/units",
            headers=op_headers,
            json={"code": "box", "name": "короб"},
        )
    ).status_code == 403

    # Manager can create OPERATOR, but CANNOT create DIRECTOR or MANAGER
    r_ok = await client.post(
        "/api/v1/users",
        headers=mgr_headers,
        json={
            "username": "op_shift_b",
            "full_name": "Бахтиер Умаров",
            "password": "Password123!",
            "role": "OPERATOR",
            "shift_name": "Смена Б",
        },
    )
    assert r_ok.status_code == 201, r_ok.text

    r_forbidden = await client.post(
        "/api/v1/users",
        headers=mgr_headers,
        json={
            "username": "mgr2",
            "full_name": "Unauthorized Manager",
            "password": "Password123!",
            "role": "MANAGER",
        },
    )
    assert r_forbidden.status_code == 403

    # Admin can view audit logs
    audit_resp = await client.get("/api/v1/audit-logs", headers=admin_headers)
    assert audit_resp.status_code == 200
    assert len(audit_resp.json()) >= 1


@pytest.mark.asyncio
async def test_update_user_stores_permissions_and_sqlite_compat(client: AsyncClient) -> None:
    """
    Регрессионный тест: обновление пользователя (смена складов store_ids, прав can_process, смены и пароля)
    работает как на основной БД (PostgreSQL), так и через ORM на SQLite (без падения type 'UUID' is not supported).
    """
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
    from app.db.base import Base
    from app.domain.enums import UserRole
    from app.models.store import Store
    from app.models.user import User
    from app.schemas.user import UserUpdate
    from app.services.user_service import update_user

    admin_headers = await login_as(client, "admin", "Admin123!")
    users = (await client.get("/api/v1/users", headers=admin_headers)).json()
    stores = (await client.get("/api/v1/stores", headers=admin_headers)).json()
    op = next(u for u in users if u["username"] == "operator")
    prod = next(s for s in stores if s["code"] == "PROD-01")

    upd = await client.patch(
        f"/api/v1/users/{op['id']}",
        headers=admin_headers,
        json={
            "full_name": "Алишер Саидов",
            "role": "OPERATOR",
            "shift_name": "Смена Обвалка",
            "store_id": prod["id"],
            "store_ids": [prod["id"]],
            "permissions": {**op["permissions"], "can_process": False},
            "is_active": True,
        },
    )
    assert upd.status_code == 200, upd.text
    body = upd.json()
    assert body["store_ids"] == [prod["id"]]
    assert [s["id"] for s in body["stores"]] == [prod["id"]]
    assert body["permissions"]["can_process"] is False

    # Проверяем идентичную ORM-логику update_user на SQLite (aiosqlite)
    eng = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    SM = async_sessionmaker(eng, class_=AsyncSession, expire_on_commit=False)
    async with SM() as sqldb:
        adm = User(username="adm_sq", full_name="Admin", password_hash="x", role=UserRole.SUPER_ADMIN.value)
        usr = User(username="op_sq", full_name="Operator", password_hash="x", role=UserRole.OPERATOR.value)
        s1 = Store(name="Склад 1", code="S1", store_type="SSP_RAW")
        s2 = Store(name="Склад 2", code="S2", store_type="PRODUCTION")
        sqldb.add_all([adm, usr, s1, s2])
        await sqldb.commit()
        updated = await update_user(
            sqldb,
            actor=adm,
            user_id=usr.id,
            payload=UserUpdate(store_ids=[s2.id], permissions={"can_process": True}),
        )
        assert updated.store_ids == [s2.id]
        assert [s.id for s in updated.stores] == [s2.id]
    await eng.dispose()
