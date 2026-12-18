"""
The extra call list (Settings -> Call list). A number is only called after the
person who answers it has read back the code it was sent.
"""
import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from app.auth.guards import AdminUser, require_role
from app.auth.principal import ADMIN
from app.aws.envelope import get_cipher
from app.notify import repo
from app.notify.notifier import get_notifier
from app.notify.phone import last4, to_e164

from .users import CodeBody, send_verification, service_errors


def _networks(value: Optional[List[int]]) -> Optional[List[int]]:
    if value is None:
        return None
    if any(n < 1 for n in value):
        raise ValueError("Network numbers start at 1.")
    return sorted(set(value))


class NewContact(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    phone: str = Field(max_length=32)
    network_ids: List[int] = Field(default_factory=list, max_length=200)
    enabled: bool = True

    @field_validator("network_ids")
    @classmethod
    def _check_networks(cls, value):
        return _networks(value)


class ContactChanges(BaseModel):
    label: Optional[str] = Field(default=None, min_length=1, max_length=80)
    phone: Optional[str] = Field(default=None, max_length=32)
    network_ids: Optional[List[int]] = Field(default=None, max_length=200)
    enabled: Optional[bool] = None

    @field_validator("network_ids")
    @classmethod
    def _check_networks(cls, value):
        return _networks(value)


def create_call_contacts_router():
    router = APIRouter(prefix="/api/call-contacts", tags=["call-list"])
    admin = require_role(ADMIN)

    @router.get("", dependencies=[Depends(admin)])
    async def list_contacts():
        with service_errors():
            return {"contacts": await repo.list_contacts()}

    @router.post("", status_code=201)
    async def add_contact(body: NewContact, principal: AdminUser):
        with service_errors():
            phone = to_e164(body.phone)
            contact = await repo.create_contact(principal, body.label.strip(), get_cipher().encrypt(phone), last4(phone),
                                                body.network_ids, body.enabled)
            await send_verification("contact", uuid.UUID(contact["id"]), phone)
            return {"contact": contact, "verification": "sent"}

    @router.patch("/{contact_id}")
    async def change_contact(contact_id: uuid.UUID, body: ContactChanges, principal: AdminUser):
        with service_errors():
            changes = body.model_dump(exclude_none=True)
            phone = changes.pop("phone", None)
            if "label" in changes:
                changes["label"] = changes["label"].strip()
            if phone is not None:
                phone = to_e164(phone)
                changes.update(phone_cipher=get_cipher().encrypt(phone), phone_last4=last4(phone))
            contact = await repo.update_contact(principal, contact_id, changes)
            if contact is None:
                raise HTTPException(status_code=404, detail="No such contact.")
            if phone is not None:
                await send_verification("contact", contact_id, phone)
            return {"contact": contact, "verification": "sent" if phone else None}

    @router.delete("/{contact_id}")
    async def remove_contact(contact_id: uuid.UUID, principal: AdminUser):
        with service_errors():
            if not await repo.delete_contact(principal, contact_id):
                raise HTTPException(status_code=404, detail="No such contact.")
            return {"status": "deleted"}

    @router.post("/{contact_id}/resend", dependencies=[Depends(admin)])
    async def resend_code(contact_id: uuid.UUID):
        with service_errors():
            sealed = await repo.contact_phone_cipher(contact_id)
            if sealed is None:
                raise HTTPException(status_code=404, detail="No such contact.")
            await send_verification("contact", contact_id, get_cipher().decrypt(sealed))
            return {"verification": "sent"}

    @router.post("/{contact_id}/confirm")
    async def confirm_code(contact_id: uuid.UUID, body: CodeBody, principal: AdminUser):
        with service_errors():
            return {"contact": await repo.check_code(principal, "contact", contact_id, body.code)}

    @router.post("/{contact_id}/aws-verify", dependencies=[Depends(admin)])
    async def aws_verify_contact(contact_id: uuid.UUID, channel: str = "VOICE"):
        with service_errors():
            sealed = await repo.contact_phone_cipher(contact_id)
            if sealed is None:
                raise HTTPException(status_code=404, detail="No such contact.")
            try:
                result = await get_notifier().start_destination_verification(get_cipher().decrypt(sealed), channel=channel)
            except Exception as exc:
                if "INVALID_IDENTITY_FOR_DESTINATION_COUNTRY" in str(exc):
                    raise HTTPException(
                        status_code=400,
                        detail="AWS cannot send a verification call to this country from the configured origination number.",
                    ) from exc
                raise HTTPException(
                    status_code=502,
                    detail="AWS destination verification could not be started.",
                ) from exc
            return result

    @router.post("/{contact_id}/aws-confirm", dependencies=[Depends(admin)])
    async def aws_confirm_contact(contact_id: uuid.UUID, body: CodeBody):
        with service_errors():
            sealed = await repo.contact_phone_cipher(contact_id)
            if sealed is None:
                raise HTTPException(status_code=404, detail="No such contact.")
            status = await get_notifier().confirm_destination_verification(get_cipher().decrypt(sealed), body.code)
            return {"status": status}

    return router
