"""add_suppliers_directory_table

Revision ID: c7d8e9f01a2b
Revises: a4f9e2c17b30
Create Date: 2026-11-30 17:40:00.000000
"""
from datetime import datetime, timezone
from typing import Sequence, Union
import uuid

from alembic import op
import sqlalchemy as sa


revision: str = "c7d8e9f01a2b"
down_revision: Union[str, Sequence[str], None] = "a4f9e2c17b30"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("suppliers"):
        op.create_table(
            "suppliers",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("name", sa.String(length=150), nullable=False),
            sa.Column("code", sa.String(length=50), nullable=True),
            sa.Column("contact_person", sa.String(length=150), nullable=True),
            sa.Column("phone", sa.String(length=64), nullable=True),
            sa.Column("address", sa.String(length=255), nullable=True),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("is_active", sa.Boolean(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index(op.f("ix_suppliers_name"), "suppliers", ["name"], unique=True)
        op.create_index(op.f("ix_suppliers_code"), "suppliers", ["code"], unique=True)
        op.create_index(op.f("ix_suppliers_is_active"), "suppliers", ["is_active"], unique=False)

    existing_count = bind.execute(sa.text("SELECT COUNT(*) FROM suppliers")).scalar_one()
    if existing_count == 0:
        now_utc = datetime.now(timezone.utc)
        suppliers_table = sa.table(
            "suppliers",
            sa.column("id", sa.Uuid()),
            sa.column("name", sa.String()),
            sa.column("code", sa.String()),
            sa.column("contact_person", sa.String()),
            sa.column("phone", sa.String()),
            sa.column("address", sa.String()),
            sa.column("is_active", sa.Boolean()),
            sa.column("created_at", sa.DateTime(timezone=True)),
        )
        op.bulk_insert(
            suppliers_table,
            [
                {
                    "id": uuid.uuid4(),
                    "name": "Фермерское хозяйство «Бахор»",
                    "code": "SUP-01",
                    "contact_person": "Шарипов Д.",
                    "phone": "+992 90 000 11 01",
                    "address": "РРП, район Рудаки",
                    "is_active": True,
                    "created_at": now_utc,
                },
                {
                    "id": uuid.uuid4(),
                    "name": "Птицефабрика «Сафо»",
                    "code": "SUP-02",
                    "contact_person": "Мирзоев К.",
                    "phone": "+992 90 000 11 02",
                    "address": "Согдийская обл., г. Худжанд",
                    "is_active": True,
                    "created_at": now_utc,
                },
                {
                    "id": uuid.uuid4(),
                    "name": "Основной поставщик",
                    "code": "SUP-03",
                    "contact_person": "Отдел закупок",
                    "phone": None,
                    "address": "г. Душанбе",
                    "is_active": True,
                    "created_at": now_utc,
                },
            ],
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if inspector.has_table("suppliers"):
        op.drop_index(op.f("ix_suppliers_is_active"), table_name="suppliers")
        op.drop_index(op.f("ix_suppliers_code"), table_name="suppliers")
        op.drop_index(op.f("ix_suppliers_name"), table_name="suppliers")
        op.drop_table("suppliers")
