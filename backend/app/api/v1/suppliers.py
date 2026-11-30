from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_client_ip, get_current_user
from app.db.session import get_db
from app.models.user import User
from app.schemas.supplier import SupplierCreate, SupplierRead, SupplierUpdate
from app.services import supplier_service

router = APIRouter(prefix="/suppliers", tags=["Suppliers"])


@router.get("", response_model=list[SupplierRead], summary="List suppliers")
async def list_suppliers(
    include_inactive: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_user),
) -> list[SupplierRead]:
    items = await supplier_service.list_suppliers(db, include_inactive=include_inactive)
    return [SupplierRead.model_validate(s) for s in items]


@router.post("", response_model=SupplierRead, status_code=status.HTTP_201_CREATED, summary="Create supplier")
async def create_supplier(
    payload: SupplierCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> SupplierRead:
    sup = await supplier_service.create_supplier(
        db, actor=current_user, payload=payload, ip_address=get_client_ip(request)
    )
    return SupplierRead.model_validate(sup)


@router.put("/{supplier_id}", response_model=SupplierRead, summary="Update supplier")
async def update_supplier(
    supplier_id: UUID,
    payload: SupplierUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> SupplierRead:
    sup = await supplier_service.update_supplier(
        db,
        actor=current_user,
        supplier_id=supplier_id,
        payload=payload,
        ip_address=get_client_ip(request),
    )
    return SupplierRead.model_validate(sup)


@router.delete("/{supplier_id}", status_code=status.HTTP_204_NO_CONTENT, summary="Deactivate supplier")
async def delete_supplier(
    supplier_id: UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> None:
    await supplier_service.delete_supplier(
        db, actor=current_user, supplier_id=supplier_id, ip_address=get_client_ip(request)
    )
