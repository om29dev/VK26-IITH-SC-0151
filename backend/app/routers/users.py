"""People who can sign in: admins manage everyone, each person manages their own phone and call opt-in."""
import logging
import uuid
from contextlib import contextmanager
from typing import Any, Dict, Literal, Optional

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from app.auth import passkeys, repo, session
from app.auth.directory import get_directory
from app.auth.guards import AdminUser, CurrentUser, auth_state, require_role
from app.auth.principal import ADMIN
from app.aws.envelope import EncryptionUnavailable, get_cipher
from app.notify import repo as notify_repo
from app.notify.notifier import get_notifier
from app.notify.phone import last4, new_code, spoken_code, to_e164

logger = logging.getLogger("routers.users")

Role = Literal["admin", "operator", "viewer"]


class NewUser(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)
    email: str = Field(max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    role: Role = "viewer"


class UserChanges(BaseModel):
    display_name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    role: Optional[Role] = None
    disabled: Optional[bool] = None


class OwnSettings(BaseModel):
    call_enabled: Optional[bool] = None
    display_name: Optional[str] = Field(default=None, min_length=1, max_length=80)


class PhoneBody(BaseModel):
    phone: str = Field(max_length=32)


class CodeBody(BaseModel):
    code: str = Field(min_length=4, max_length=12)


@contextmanager
def service_errors():
    """Store and key problems become 503s with a plain message; bad input becomes 400."""
    try:
        yield
    except repo.DatabaseUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except EncryptionUnavailable as exc:
        logger.error(str(exc))
        raise HTTPException(status_code=503, detail="Phone numbers cannot be stored: no encryption key is configured.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def send_verification(kind: str, target_id: uuid.UUID, phone: str):
    code = new_code()
    await notify_repo.store_code(kind, target_id, code)
    try:
        await get_notifier().call(phone, spoken_code(code))
    except Exception as exc:
        if "ConflictException" in type(exc).__name__ or "DESTINATION_PHONE_NUMBER_NOT_VERIFIED" in str(exc):
            logger.info(f"Destination ***{phone[-4:]} not verified in AWS sandbox; starting AWS verification.")
            try:
                await get_notifier().start_destination_verification(phone, channel="VOICE")
            except Exception as ver_exc:
                logger.warning(f"AWS destination verification for ***{phone[-4:]} failed: {type(ver_exc).__name__}: {ver_exc}")
                if "INVALID_IDENTITY_FOR_DESTINATION_COUNTRY" in str(ver_exc):
                    raise HTTPException(
                        status_code=400,
                        detail="AWS cannot send a verification call to this country from the configured origination number.",
                    ) from ver_exc
                raise HTTPException(
                    status_code=502,
                    detail="AWS destination verification could not be started.",
                ) from ver_exc
            return
        logger.warning(f"Verification call to ***{phone[-4:]} failed: {type(exc).__name__}")
        raise HTTPException(status_code=502, detail="The verification call could not be placed.") from exc


def create_users_router():
    router = APIRouter(prefix="/api/users", tags=["users"])
    admin = require_role(ADMIN)

    @router.get("/me")
    async def me(principal: CurrentUser):
        with service_errors():
            user = await repo.ensure_user(principal)
            sealed = await repo.user_phone_cipher(uuid.UUID(user["id"]))
            user["phone"] = get_cipher().decrypt(sealed) if sealed else None
            return {"user": user, "role": principal.role}

    @router.patch("/me")
    async def update_me(body: OwnSettings, principal: CurrentUser):
        with service_errors():
            user = await repo.ensure_user(principal)
            changes: Dict[str, Any] = {}
            if body.call_enabled is not None:
                if body.call_enabled and not user["phone_verified"]:
                    raise HTTPException(status_code=400, detail="Verify your phone number before turning on calls.")
                changes["call_enabled"] = body.call_enabled
            if body.display_name is not None:
                changes["display_name"] = body.display_name.strip()
            if not changes:
                return {"user": user}
            action = "user.calls.on" if body.call_enabled else ("user.calls.off" if body.call_enabled is False else "user.update")
            updated = await repo.update_user(principal, uuid.UUID(user["id"]), changes, action)
            return {"user": updated}

    @router.get("/me/sessions")
    async def my_sessions(request: Request, principal: CurrentUser):
        with service_errors():
            user = await repo.ensure_user(principal)
            current_jti = session.decode_session_jti(request.cookies.get(session.SESSION_COOKIE))
            return {"sessions": await session.list_sessions(uuid.UUID(user["id"]), current_jti)}

    @router.delete("/me/sessions/{session_id}")
    async def discard_my_session(session_id: uuid.UUID, principal: CurrentUser):
        with service_errors():
            user = await repo.ensure_user(principal)
            if not await session.revoke_session(uuid.UUID(user["id"]), session_id):
                raise HTTPException(status_code=404, detail="Session not found or already discarded.")
            return {"status": "discarded"}

    @router.post("/me/sessions/discard-others")
    async def discard_my_other_sessions(request: Request, principal: CurrentUser):
        with service_errors():
            user = await repo.ensure_user(principal)
            current_jti = session.decode_session_jti(request.cookies.get(session.SESSION_COOKIE))
            count = await session.discard_other_sessions(uuid.UUID(user["id"]), current_jti)
            return {"discarded": count}

    @router.put("/me/phone")
    async def set_my_phone(body: PhoneBody, principal: CurrentUser):
        with service_errors():
            phone = to_e164(body.phone)
            user = await repo.ensure_user(principal)
            user_id = uuid.UUID(user["id"])
            updated = await repo.set_user_phone(principal, user_id, get_cipher().encrypt(phone), last4(phone))
            await send_verification("user", user_id, phone)
            return {"user": updated, "verification": "sent"}

    @router.post("/me/phone/resend")
    async def resend_my_code(principal: CurrentUser):
        with service_errors():
            user = await repo.ensure_user(principal)
            sealed = await repo.user_phone_cipher(uuid.UUID(user["id"]))
            if not sealed:
                raise HTTPException(status_code=400, detail="Add a phone number first.")
            await send_verification("user", uuid.UUID(user["id"]), get_cipher().decrypt(sealed))
            return {"verification": "sent"}

    @router.post("/me/phone/confirm")
    async def confirm_my_phone(body: CodeBody, principal: CurrentUser):
        with service_errors():
            user = await repo.ensure_user(principal)
            await notify_repo.check_code(principal, "user", uuid.UUID(user["id"]), body.code)
            return {"user": await repo.get_user(uuid.UUID(user["id"]))}

    @router.get("/me/passkeys")
    async def my_passkeys(principal: CurrentUser):
        with service_errors():
            return {"passkeys": await passkeys.list_passkeys(await repo.ensure_user(principal))}

    @router.post("/me/passkeys/options")
    async def passkey_options(principal: CurrentUser):
        """WebAuthn creation options; the browser passes them to navigator.credentials.create()."""
        with service_errors():
            return Response(await passkeys.registration_options(await repo.ensure_user(principal)), media_type="application/json")

    @router.post("/me/passkeys", status_code=201)
    async def add_passkey(credential: Dict[str, Any], principal: CurrentUser):
        with service_errors():
            return {"passkey": await passkeys.register(principal, await repo.ensure_user(principal), credential)}

    @router.delete("/me/passkeys/{credential_id}")
    async def remove_passkey(credential_id: str, principal: CurrentUser):
        with service_errors():
            if not await passkeys.remove_passkey(principal, await repo.ensure_user(principal), credential_id):
                raise HTTPException(status_code=404, detail="No such passkey.")
            return {"status": "deleted"}

    @router.get("", dependencies=[Depends(admin)])
    async def list_users():
        with service_errors():
            return {"users": await repo.list_users()}

    @router.get("/audit", dependencies=[Depends(admin)])
    async def audit(limit: int = 100):
        with service_errors():
            return {"entries": await repo.recent_audit(max(1, min(limit, 500)))}

    @router.post("", status_code=201)
    async def create_user(body: NewUser, principal: AdminUser):
        with service_errors():
            email = body.email.strip().lower()
            sub = await get_directory().create(email, body.display_name.strip(), body.role)
            try:
                user = await repo.create_user(principal, body.display_name.strip(), email, body.role, sub)
            except asyncpg.UniqueViolationError as exc:
                raise HTTPException(status_code=409, detail="A user with that email already exists.") from exc
            return {"user": user}

    @router.patch("/{user_id}")
    async def update_user(user_id: uuid.UUID, body: UserChanges, principal: AdminUser):
        changes = body.model_dump(exclude_none=True)
        if "display_name" in changes:
            changes["display_name"] = changes["display_name"].strip()
        with service_errors():
            target = await repo.get_user(user_id)
            if target is None:
                raise HTTPException(status_code=404, detail="No such user.")
            if target["cognito_sub"] == principal.sub and (changes.get("disabled") or changes.get("role", ADMIN) != ADMIN):
                raise HTTPException(status_code=400, detail="You cannot disable yourself or remove your own admin role.")
            directory = get_directory()
            if "role" in changes and changes["role"] != target["role"]:
                await directory.set_role(target["cognito_sub"], changes["role"])
            if "disabled" in changes and changes["disabled"] != target["disabled"]:
                await directory.set_disabled(target["cognito_sub"], changes["disabled"])
            action = "user.disable" if changes.get("disabled") else "user.update"
            updated = await repo.update_user(principal, user_id, changes, action)
            auth_state.forget(target["cognito_sub"])
            if changes.get("disabled"):
                await session.revoke_all_user_sessions(user_id)
            return {"user": updated}

    @router.get("/{user_id}/sessions", dependencies=[Depends(admin)])
    async def user_sessions(user_id: uuid.UUID):
        with service_errors():
            target = await repo.get_user(user_id)
            if target is None:
                raise HTTPException(status_code=404, detail="No such user.")
            return {"sessions": await session.list_sessions(user_id)}

    @router.post("/{user_id}/sessions/revoke-all", dependencies=[Depends(admin)])
    async def revoke_user_sessions(user_id: uuid.UUID):
        with service_errors():
            target = await repo.get_user(user_id)
            if target is None:
                raise HTTPException(status_code=404, detail="No such user.")
            count = await session.revoke_all_user_sessions(user_id)
            return {"revoked": count}

    return router
