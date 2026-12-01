from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db.session import get_db
from app.models.user import User
from app.schemas.audit import GroupedHistoryResponse
from app.api.v1 import (
    audit,
    auth,
    constructor,
    passports,
    products,
    stores,
    suppliers,
    transactions,
    users,
)

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(auth.router)
api_router.include_router(users.router)
api_router.include_router(stores.router, prefix="/stores", tags=["Stores"])
api_router.include_router(suppliers.router)
api_router.include_router(products.router)
api_router.include_router(transactions.router)
api_router.include_router(passports.router)
api_router.include_router(constructor.router)
api_router.include_router(audit.router)


@api_router.get("/history/me", response_model=GroupedHistoryResponse, tags=["History"])
async def get_history_me(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> GroupedHistoryResponse:
    """Возвращает историю действий текущего пользователя, сгруппированную по складам."""
    return await audit.audit_service.get_user_grouped_history(db, user=current_user)
