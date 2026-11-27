from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class AuditUserSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    username: str
    full_name: str
    role: str


class AuditLogRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    user_id: UUID | None
    action: str
    entity: str
    entity_id: str | None
    old_value: dict[str, Any] | None
    new_value: dict[str, Any] | None
    payload: dict[str, Any]
    ip_address: str | None
    created_at: datetime
    user: AuditUserSummary | None = None


class HumanHistoryItemDetails(BaseModel):
    date_time: str
    store: str
    action: str
    passport_code: str | None = None
    product_name: str | None = None
    qty: str | None = None
    state: str | None = None
    from_location: str | None = None
    to_location: str | None = None
    operator: str | None = None
    notes: str | None = None


class HumanHistoryItem(BaseModel):
    id: str
    action_type: str
    badge_variant: str  # emerald, red, purple, blue, slate, amber
    title: str
    store_name: str
    store_code: str | None = None
    store_type: str
    timestamp: str
    created_at: datetime
    details: HumanHistoryItemDetails


class GroupedHistoryResponse(BaseModel):
    groups: dict[str, list[HumanHistoryItem]]
    group_titles: dict[str, str]
    total_count: int
