from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, require_roles
from app.db.session import get_db
from app.domain.enums import UserRole
from app.models.audit_log import AuditLog
from app.models.user import User
from app.schemas.audit import AuditLogRead, GroupedHistoryResponse
from app.services import audit_service

router = APIRouter(prefix="/audit-logs", tags=["Audit Logs"])


@router.get("/my-grouped", response_model=GroupedHistoryResponse)
@router.get("/me/grouped", response_model=GroupedHistoryResponse)
async def get_my_grouped_history(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> GroupedHistoryResponse:
    """Возвращает личные действия пользователя, сгруппированные по складам и системе."""
    return await audit_service.get_user_grouped_history(db, user=current_user)


@router.get("/my", response_model=list[AuditLogRead])
async def list_my_audit_logs(
    limit: int = Query(default=150, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[AuditLog]:
    stmt = (
        select(AuditLog)
        .where(AuditLog.user_id == current_user.id)
        .order_by(AuditLog.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    result = await db.execute(stmt)
    return list(result.scalars().all())


@router.get("", response_model=list[AuditLogRead])
async def list_audit_logs(
    entity: str | None = Query(default=None),
    action: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.DIRECTOR)),
) -> list[AuditLog]:
    stmt = (
        select(AuditLog)
        .order_by(AuditLog.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    if entity:
        stmt = stmt.where(AuditLog.entity == entity)
    if action:
        stmt = stmt.where(AuditLog.action == action)
    result = await db.execute(stmt)
    return list(result.scalars().all())
