from httpx import AsyncClient

from tests.conftest import login_as


async def test_backend_smoke(client: AsyncClient) -> None:
    """Базовый smoke-тест работоспособности бэкенда: health, auth, БД и основные API."""
    health_resp = await client.get("/health")
    assert health_resp.status_code == 200
    assert health_resp.json()["status"] == "ok"

    headers = await login_as(client, "admin", "Admin123!")

    me_resp = await client.get("/api/v1/auth/me", headers=headers)
    assert me_resp.status_code == 200
    assert me_resp.json()["username"] == "admin"

    stores_resp = await client.get("/api/v1/stores", headers=headers)
    assert stores_resp.status_code == 200
    assert len(stores_resp.json()) >= 1

    products_resp = await client.get("/api/v1/products", headers=headers)
    assert products_resp.status_code == 200
    assert len(products_resp.json()) >= 1

    passports_resp = await client.get("/api/v1/passports/in-transit", headers=headers)
    assert passports_resp.status_code == 200
