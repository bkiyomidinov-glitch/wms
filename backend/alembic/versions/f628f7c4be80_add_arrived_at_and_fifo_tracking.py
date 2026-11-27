"""add_arrived_at_and_fifo_tracking

Revision ID: f628f7c4be80
Revises: a8fc0984863a
Create Date: 2026-11-24 17:30:17.063366
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'f628f7c4be80'
down_revision: Union[str, Sequence[str], None] = 'a8fc0984863a'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Add arrived_at_store_at to passports, backfill from created_at, set nullable=False, create index
    op.add_column('passports', sa.Column('arrived_at_store_at', sa.DateTime(timezone=True), nullable=True))
    op.execute("UPDATE passports SET arrived_at_store_at = created_at WHERE arrived_at_store_at IS NULL")
    op.alter_column('passports', 'arrived_at_store_at', nullable=False)
    op.create_index(op.f('ix_passports_arrived_at_store_at'), 'passports', ['arrived_at_store_at'], unique=False)

    # 2. Add fifo_bypassed and recommended_passport_code to passport_events
    op.add_column('passport_events', sa.Column('fifo_bypassed', sa.Boolean(), server_default=sa.text('false'), nullable=False))
    op.add_column('passport_events', sa.Column('recommended_passport_code', sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column('passport_events', 'recommended_passport_code')
    op.drop_column('passport_events', 'fifo_bypassed')
    op.drop_index(op.f('ix_passports_arrived_at_store_at'), table_name='passports')
    op.drop_column('passports', 'arrived_at_store_at')
