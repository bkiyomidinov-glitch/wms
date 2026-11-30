from uuid import UUID

from fastapi import APIRouter, Depends, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_client_ip, get_current_user, require_permission
from app.db.session import get_db
from app.models.user import User
from app.schemas.user import EmployeeOptionRead, UserCreate, UserRead, UserUpdate
from app.services import user_service

router = APIRouter(prefix="/users", tags=["Users & RBAC"])


@router.get("/responsible-options", response_model=list[EmployeeOptionRead])
async def get_responsible_options(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_user),
) -> list[User]:
    """Безопасный список активных сотрудников для выбора ответственного на операциях."""
    return await user_service.list_active_employee_options(db)


@router.get("", response_model=list[UserRead])
async def get_users(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_permission("can_manage_users")),
) -> list[User]:
    return await user_service.list_users(db)


@router.post("", response_model=UserRead, status_code=status.HTTP_201_CREATED)
async def create_user(
    payload: UserCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_permission("can_manage_users")),
) -> User:
    return await user_service.create_user(
        db, actor=actor, payload=payload, ip_address=get_client_ip(request)
    )


@router.patch("/{user_id}", response_model=UserRead)
async def update_user(
    user_id: UUID,
    payload: UserUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    actor: User = Depends(require_permission("can_manage_users")),
) -> User:
    return await user_service.update_user(
        db, actor=actor, user_id=user_id, payload=payload, ip_address=get_client_ip(request)
    )
