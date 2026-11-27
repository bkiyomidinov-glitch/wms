"""universal_processing_acts_and_loss_reason

Revision ID: 9c1b2d4f5a7e
Revises: f628f7c4be80
Create Date: 2026-11-26 14:50:00.000000
"""
from typing import Sequence, Union
import uuid

from alembic import op
import sqlalchemy as sa


revision: str = "9c1b2d4f5a7e"
down_revision: Union[str, Sequence[str], None] = "f628f7c4be80"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Add loss_reason TEXT NULL to processing_acts
    op.add_column("processing_acts", sa.Column("loss_reason", sa.Text(), nullable=True))

    # 2. Create processing_act_inputs table for extensible N -> 1 / 1 -> N processing lineage
    op.create_table(
        "processing_act_inputs",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("processing_act_id", sa.Uuid(), nullable=False),
        sa.Column("passport_id", sa.Uuid(), nullable=False),
        sa.Column("input_qty", sa.Numeric(12, 3), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["processing_act_id"], ["processing_acts.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["passport_id"], ["passports.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_processing_act_inputs_processing_act_id"),
        "processing_act_inputs",
        ["processing_act_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_processing_act_inputs_passport_id"),
        "processing_act_inputs",
        ["passport_id"],
        unique=False,
    )

    # 3. Backfill existing processing_acts into processing_act_inputs
    conn = op.get_bind()
    rows = conn.execute(
        sa.text("SELECT id, source_passport_id, input_qty, created_at FROM processing_acts")
    ).fetchall()
    for row in rows:
        conn.execute(
            sa.text(
                "INSERT INTO processing_act_inputs (id, processing_act_id, passport_id, input_qty, created_at) "
                "VALUES (:id, :act_id, :passport_id, :input_qty, :created_at)"
            ),
            {
                "id": uuid.uuid4(),
                "act_id": row[0],
                "passport_id": row[1],
                "input_qty": row[2],
                "created_at": row[3],
            },
        )


def downgrade() -> None:
    op.drop_index(op.f("ix_processing_act_inputs_passport_id"), table_name="processing_act_inputs")
    op.drop_index(
        op.f("ix_processing_act_inputs_processing_act_id"),
        table_name="processing_act_inputs",
    )
    op.drop_table("processing_act_inputs")
    op.drop_column("processing_acts", "loss_reason")
