from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError, NotFoundError, PermissionDeniedError
from app.models.supplier import Supplier
from app.models.user import User
from app.schemas.supplier import SupplierCreate, SupplierUpdate
from app.services.audit_service import record_audit


def ensure_can_manage_suppliers(actor: User) -> None:
    if actor.role in ("SUPER_ADMIN", "DIRECTOR"):
        return
    if actor.has_permission("can_manage_stores") or actor.has_permission("can_manage_products"):
        return
    raise PermissionDeniedError("Недостаточно прав для управления справочником поставщиков")


async def list_suppliers(
    db: AsyncSession, *, include_inactive: bool = False
) -> list[Supplier]:
    stmt = select(Supplier).order_by(Supplier.name.asc())
    if not include_inactive:
        stmt = stmt.where(Supplier.is_active.is_(True))
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def get_supplier(db: AsyncSession, supplier_id: UUID) -> Supplier:
    res = await db.execute(select(Supplier).where(Supplier.id == supplier_id))
    sup = res.scalar_one_or_none()
    if not sup:
        raise NotFoundError("Поставщик не найден")
    return sup


async def create_supplier(
    db: AsyncSession,
    *,
    actor: User,
    payload: SupplierCreate,
    ip_address: str | None = None,
) -> Supplier:
    ensure_can_manage_suppliers(actor)

    clean_name = payload.name.strip()
    existing = await db.execute(
        select(Supplier).where(func.lower(Supplier.name) == clean_name.lower())
    )
    if existing.scalar_one_or_none():
        raise ConflictError(f"Поставщик «{clean_name}» уже существует")

    clean_code = payload.code.strip() if payload.code and payload.code.strip() else None
    if clean_code:
        existing_code = await db.execute(
            select(Supplier).where(func.lower(Supplier.code) == clean_code.lower())
        )
        if existing_code.scalar_one_or_none():
            raise ConflictError(f"Поставщик с кодом «{clean_code}» уже существует")

    supplier = Supplier(
        name=clean_name,
        code=clean_code,
        contact_person=payload.contact_person.strip() if payload.contact_person else None,
        phone=payload.phone.strip() if payload.phone else None,
        address=payload.address.strip() if payload.address else None,
        notes=payload.notes.strip() if payload.notes else None,
        is_active=payload.is_active,
    )
    db.add(supplier)
    await db.flush()

    await record_audit(
        db,
        user_id=actor.id,
        action="SUPPLIER_CREATE",
        entity="supplier",
        entity_id=supplier.id,
        new_value={
            "name": supplier.name,
            "code": supplier.code,
            "contact_person": supplier.contact_person,
            "phone": supplier.phone,
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(supplier)
    return supplier


async def update_supplier(
    db: AsyncSession,
    *,
    actor: User,
    supplier_id: UUID,
    payload: SupplierUpdate,
    ip_address: str | None = None,
) -> Supplier:
    ensure_can_manage_suppliers(actor)
    supplier = await get_supplier(db, supplier_id)
    old_value = {
        "name": supplier.name,
        "code": supplier.code,
        "contact_person": supplier.contact_person,
        "phone": supplier.phone,
        "address": supplier.address,
        "notes": supplier.notes,
        "is_active": supplier.is_active,
    }

    if payload.name is not None:
        clean_name = payload.name.strip()
        if clean_name.lower() != supplier.name.lower():
            existing = await db.execute(
                select(Supplier).where(
                    func.lower(Supplier.name) == clean_name.lower(),
                    Supplier.id != supplier.id,
                )
            )
            if existing.scalar_one_or_none():
                raise ConflictError(f"Поставщик «{clean_name}» уже существует")
        supplier.name = clean_name

    if payload.code is not None:
        clean_code = payload.code.strip() or None
        if clean_code and clean_code.lower() != (supplier.code or "").lower():
            existing_code = await db.execute(
                select(Supplier).where(
                    func.lower(Supplier.code) == clean_code.lower(),
                    Supplier.id != supplier.id,
                )
            )
            if existing_code.scalar_one_or_none():
                raise ConflictError(f"Поставщик с кодом «{clean_code}» уже существует")
        supplier.code = clean_code

    if payload.contact_person is not None:
        supplier.contact_person = payload.contact_person.strip() or None
    if payload.phone is not None:
        supplier.phone = payload.phone.strip() or None
    if payload.address is not None:
        supplier.address = payload.address.strip() or None
    if payload.notes is not None:
        supplier.notes = payload.notes.strip() or None
    if payload.is_active is not None:
        supplier.is_active = payload.is_active

    await record_audit(
        db,
        user_id=actor.id,
        action="SUPPLIER_UPDATE",
        entity="supplier",
        entity_id=supplier.id,
        old_value=old_value,
        new_value={
            "name": supplier.name,
            "code": supplier.code,
            "contact_person": supplier.contact_person,
            "phone": supplier.phone,
            "address": supplier.address,
            "notes": supplier.notes,
            "is_active": supplier.is_active,
        },
        ip_address=ip_address,
    )
    await db.commit()
    await db.refresh(supplier)
    return supplier


async def delete_supplier(
    db: AsyncSession,
    *,
    actor: User,
    supplier_id: UUID,
    ip_address: str | None = None,
) -> None:
    ensure_can_manage_suppliers(actor)
    supplier = await get_supplier(db, supplier_id)
    old_active = supplier.is_active
    supplier.is_active = False

    await record_audit(
        db,
        user_id=actor.id,
        action="SUPPLIER_DEACTIVATE",
        entity="supplier",
        entity_id=supplier.id,
        old_value={"is_active": old_active},
        new_value={"is_active": False},
        ip_address=ip_address,
    )
    await db.commit()
