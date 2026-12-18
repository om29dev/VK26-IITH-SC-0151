"""Register, sign in and reset a password against the Cognito user pool. Every route here is public."""
import logging
import uuid
from contextlib import contextmanager
from datetime import date
from typing import Annotated, Optional

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator

from app.auth import cognito, guards, repo, session
from app.auth.cognito import CognitoError
from app.aws.envelope import EncryptionUnavailable, get_cipher
from app.notify.phone import last4, to_e164

logger = logging.getLogger("routers.auth")

PHONE_COOKIE = "niriksha_phone"
PHONE_COOKIE_SEC = 15 * 60

Email = Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=254,
                                         pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Password = Annotated[str, Field(min_length=8, max_length=128)]
Code = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^\d{6}$")]
Phone = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)]

BAD_CODE = "That code is wrong or has expired."
WRONG_LOGIN = "Wrong email or password."

# Cognito error name -> what the person is told
ANSWERS = {
    "CodeMismatchException": (400, BAD_CODE),
    "ExpiredCodeException": (400, BAD_CODE),
    "NotAuthorizedException": (401, WRONG_LOGIN),
    "UserNotFoundException": (401, WRONG_LOGIN),
    "LimitExceededException": (429, "Too many tries. Wait a while and try again."),
    "TooManyRequestsException": (429, "Too many tries. Wait a while and try again."),
    "TooManyFailedAttemptsException": (429, "Too many tries. Wait a while and try again."),
    "CodeDeliveryFailureException": (502, "The code could not be sent. Try again shortly."),
}


def _past_date(value: date) -> date:
    if not date(1900, 1, 1) <= value < date.today():
        raise ValueError("Enter a real birthdate.")
    return value


class Registration(BaseModel):
    name: Name
    email: Email
    phone: Phone
    birthdate: Annotated[date, AfterValidator(_past_date)]
    password: Password
    confirm_password: str = Field(max_length=128)

    @model_validator(mode="after")
    def passwords_match(self):
        if self.password != self.confirm_password:
            raise ValueError("The passwords do not match.")
        return self


class Credentials(BaseModel):
    email: Email
    password: str = Field(min_length=1, max_length=128)


class Login(Credentials):
    # False keeps the cookie only until the browser closes; the token still expires on its own
    remember: bool = True


class Confirmation(Credentials):
    code: Code


class EmailOnly(BaseModel):
    email: Email


class Reset(BaseModel):
    email: Email
    code: Code
    password: Password


class PhoneCode(BaseModel):
    code: Code


@contextmanager
def service_errors():
    try:
        yield
    except repo.DatabaseUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except cognito.NotConfigured as exc:
        raise HTTPException(status_code=503, detail=f"Sign-in is not set up: {exc.message}") from exc
    except CognitoError as exc:
        if exc.code in ("InvalidPasswordException", "InvalidParameterException"):
            raise HTTPException(status_code=400, detail=exc.message) from exc
        if exc.code not in ANSWERS:
            logger.error(f"Cognito failed: {exc.code}: {exc.message}")
        status, detail = ANSWERS.get(exc.code, (502, "The sign-in service did not answer. Try again shortly."))
        raise HTTPException(status_code=status, detail=detail) from exc
    except EncryptionUnavailable as exc:
        logger.error(str(exc))
        raise HTTPException(status_code=503, detail="Phone numbers cannot be stored: no encryption key is configured.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _secure(request: Request) -> bool:
    return "https" in (request.url.scheme, request.headers.get("x-forwarded-proto"))


async def start_session(request: Request, response: Response, access_token: str, persist: bool = True) -> dict:
    """Mirrors the user Cognito confirmed and sets the session cookie."""
    attributes = await cognito.user(access_token)
    row = await session.mirror(attributes)
    if row["disabled"]:
        raise HTTPException(status_code=403, detail="This account has been disabled.")
    number = attributes.get("phone_number")
    if number and not row["phone_verified"]:
        try:
            born = attributes.get("birthdate")
            await session.save_phone(row["id"], date.fromisoformat(born) if born else None, get_cipher().encrypt(number),
                                     last4(number), attributes.get("phone_number_verified") == "true")
        except (EncryptionUnavailable, ValueError) as exc:
            # The account works without it; only calls need the number
            logger.warning(f"Phone number not stored: {exc}")
    session.forget(row["cognito_sub"])
    jti = uuid.uuid4().hex
    client_ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else None)
    try:
        await session.record_session(row["id"], jti, request.headers.get("user-agent"), client_ip)
    except Exception as exc:
        logger.debug(f"Session record skipped: {exc}")
    response.set_cookie(session.SESSION_COOKIE, session.session_token(row, jti=jti),
                        max_age=session.SESSION_TTL_SEC if persist else None,
                        httponly=True, samesite="lax", secure=_secure(request))
    return {"user": {"name": row["display_name"], "email": row["email"]}}


async def text_phone_code(access_token: str) -> str:
    """'sent', or 'unavailable' when the SMS could not go out. Registration never depends on it."""
    try:
        await cognito.send_phone_code(access_token)
    except CognitoError as exc:
        logger.warning(f"SMS code not sent: {exc.code}: {exc.message}")
        return "unavailable"
    return "sent"


def require_accounts():
    if guards.auth_state.mode != "cognito":
        raise HTTPException(status_code=404, detail="Accounts are not managed here.")


def create_auth_router():
    router = APIRouter(prefix="/api/auth", tags=["auth"])

    @router.get("/session")
    async def current_session(request: Request):
        """Who is signed in, if anyone. Never refuses, so the dashboard can decide what to show."""
        try:
            with service_errors():
                who = await guards.current_principal(request)
        except HTTPException as exc:
            if exc.status_code not in (401, 403):
                raise
            return {"mode": guards.auth_state.mode, "user": None}
        return {"mode": guards.auth_state.mode, "user": {"name": who.label, "email": who.email}}

    @router.post("/register", status_code=202)
    async def register(body: Registration):
        require_accounts()
        with service_errors():
            phone = to_e164(body.phone)
            get_cipher()  # fail before creating an account whose number could not be stored
            try:
                await cognito.sign_up(body.email, body.password, body.name, body.birthdate.isoformat(), phone)
            except CognitoError as exc:
                if exc.code != "UsernameExistsException":
                    raise
                # The same answer as a new address, so this cannot be used to find accounts
                try:
                    await cognito.resend_sign_up_code(body.email)
                except CognitoError as again:
                    logger.info(f"No new sign-up code: {again.code}")
        return {"status": "code_sent"}

    @router.post("/register/confirm")
    async def confirm(body: Confirmation, request: Request, response: Response):
        require_accounts()
        with service_errors():
            try:
                await cognito.confirm_sign_up(body.email, body.code)
            except CognitoError as exc:
                if exc.code in ("NotAuthorizedException", "UserNotFoundException", "AliasExistsException"):
                    raise HTTPException(status_code=400, detail=BAD_CODE) from exc
                raise
            try:
                token = await cognito.sign_in(body.email, body.password)
            except CognitoError as exc:
                if exc.code != "NotAuthorizedException":
                    raise
                # Someone had started registering this address with another password
                raise HTTPException(status_code=409, detail="Your email is confirmed. Set your password with Forgot password.") from exc
            answer = await start_session(request, response, token)
            sms = await text_phone_code(token)
        response.set_cookie(PHONE_COOKIE, token, max_age=PHONE_COOKIE_SEC, path="/api/auth", httponly=True,
                            samesite="lax", secure=_secure(request))
        return {**answer, "sms": sms}

    @router.post("/register/phone/send", status_code=202)
    async def resend_phone_code(request: Request):
        require_accounts()
        token: Optional[str] = request.cookies.get(PHONE_COOKIE)
        if not token:
            raise HTTPException(status_code=400, detail="This took too long. Skip for now and add the number later.")
        return {"sms": await text_phone_code(token)}

    @router.post("/register/phone/verify")
    async def verify_phone(body: PhoneCode, request: Request, response: Response):
        require_accounts()
        token = request.cookies.get(PHONE_COOKIE)
        if not token:
            raise HTTPException(status_code=400, detail="This took too long. Skip for now and add the number later.")
        with service_errors():
            await cognito.verify_phone(token, body.code)
            attributes = await cognito.user(token)
            row = await session.mirror(attributes)
            number = attributes["phone_number"]
            await session.save_phone(row["id"], None, get_cipher().encrypt(number), last4(number), True)
        response.delete_cookie(PHONE_COOKIE, path="/api/auth")
        return {"status": "verified"}

    @router.post("/login")
    async def login(body: Login, request: Request, response: Response):
        require_accounts()
        with service_errors():
            try:
                token = await cognito.sign_in(body.email, body.password)
            except CognitoError as exc:
                if exc.code != "UserNotConfirmedException":
                    raise
                await cognito.resend_sign_up_code(body.email)
                raise HTTPException(status_code=409, detail="Confirm your email first. We sent you a new code.") from exc
            return await start_session(request, response, token, persist=body.remember)

    @router.post("/forgot", status_code=202)
    async def forgot(body: EmailOnly):
        require_accounts()
        with service_errors():
            try:
                await cognito.forgot_password(body.email)
            except CognitoError as exc:
                # Unknown or unconfirmed addresses must look like any other
                if exc.code not in ("UserNotFoundException", "InvalidParameterException", "NotAuthorizedException"):
                    raise
        return {"status": "code_sent"}

    @router.post("/reset")
    async def reset(body: Reset, request: Request, response: Response):
        require_accounts()
        with service_errors():
            try:
                await cognito.reset_password(body.email, body.code, body.password)
            except CognitoError as exc:
                if exc.code in ("UserNotFoundException", "NotAuthorizedException"):
                    raise HTTPException(status_code=400, detail=BAD_CODE) from exc
                raise
            await session.end_sessions(body.email)
            return await start_session(request, response, await cognito.sign_in(body.email, body.password))

    @router.post("/logout", status_code=204)
    async def logout(request: Request, response: Response):
        response.delete_cookie(session.SESSION_COOKIE, httponly=True, samesite="lax", secure=_secure(request))

    return router
