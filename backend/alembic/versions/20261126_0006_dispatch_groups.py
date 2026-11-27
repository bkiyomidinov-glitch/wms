"""add_dispatch_groups_table_and_links

Revision ID: a4f9e2c17b30
Revises: 9c1b2d4f5a7e
Create Date: 2026-11-26 17:40:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a4f9e2c17b30"
down_revision: Union[str, Sequence[str], None] = "9c1b2d4f5a7e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "dispatch_groups",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("group_code", sa.String(length=32), nullable=False),
        sa.Column("from_store_id", sa.Uuid(), nullable=False),
        sa.Column("to_store_id", sa.Uuid(), nullable=False),
        sa.Column("created_by_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["created_by_id"], ["users.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["from_store_id"], ["stores.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["to_store_id"], ["stores.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_dispatch_groups_group_code"), "dispatch_groups", ["group_code"], unique=True)
    op.create_index(op.f("ix_dispatch_groups_from_store_id"), "dispatch_groups", ["from_store_id"], unique=False)
    op.create_index(op.f("ix_dispatch_groups_to_store_id"), "dispatch_groups", ["to_store_id"], unique=False)
    op.create_index(op.f("ix_dispatch_groups_created_by_id"), "dispatch_groups", ["created_by_id"], unique=False)
    op.create_index(op.f("ix_dispatch_groups_status"), "dispatch_groups", ["status"], unique=False)

    op.add_column("passports", sa.Column("dispatch_group_id", sa.Uuid(), nullable=True))
    op.create_index(op.f("ix_passports_dispatch_group_id"), "passports", ["dispatch_group_id"], unique=False)
    op.create_foreign_key(
        "fk_passports_dispatch_group_id",
        "passports",
        "dispatch_groups",
        ["dispatch_group_id"],
        ["id"],
        ondelete="SET NULL",
    )

    op.add_column("passport_events", sa.Column("dispatch_group_id", sa.Uuid(), nullable=True))
    op.create_index(op.f("ix_passport_events_dispatch_group_id"), "passport_events", ["dispatch_group_id"], unique=False)
    op.create_foreign_key(
        "fk_passport_events_dispatch_group_id",
        "passport_events",
        "dispatch_groups",
        ["dispatch_group_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint("fk_passport_events_dispatch_group_id", "passport_events", type_="foreignkey")
    op.drop_index(op.f("ix_passport_events_dispatch_group_id"), table_name="passport_events")
    op.drop_column("passport_events", "dispatch_group_id")

    op.drop_constraint("fk_passports_dispatch_group_id", "passports", type_="foreignkey")
    op.drop_index(op.f("ix_passports_dispatch_group_id"), table_name="passports")
    op.drop_column("passports", "dispatch_group_id")

    op.drop_index(op.f("ix_dispatch_groups_status"), table_name="dispatch_groups")
    op.drop_index(op.f("ix_dispatch_groups_created_by_id"), table_name="dispatch_groups")
    op.drop_index(op.f("ix_dispatch_groups_to_store_id"), table_name="dispatch_groups")
    op.drop_index(op.f("ix_dispatch_groups_from_store_id"), table_name="dispatch_groups")
    op.drop_index(op.f("ix_dispatch_groups_group_code"), table_name="dispatch_groups")
    op.drop_table("dispatch_groups")
