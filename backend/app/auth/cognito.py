"""
The Cognito user pool: passwords, email codes and SMS codes live there, not here.

Only the pool's public app-client operations are used, which are unsigned, so
signing in works without AWS credentials on the machine.
"""
import asyncio
from functools import lru_cache
from typing import Optional

import boto3
from botocore import UNSIGNED
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.aws.settings import aws_settings


class CognitoError(Exception):
    """Cognito refused or could not be reached. `code` is the AWS error name."""

    def __init__(self, code: str, message: str = ""):
        super().__init__(message or code)
        self.code = code
        self.message = message


class NotConfigured(CognitoError):
    def __init__(self):
        super().__init__("NotConfigured", "COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID are not set.")


_client = None


def set_client(client):
    """Tests put a fake pool here."""
    global _client
    _client = client


@lru_cache(maxsize=1)
def _unsigned(region: str):
    # Unsigned, so boto3 never looks for credentials, which would fail where there are none
    return boto3.client("cognito-idp", region_name=region, config=Config(
        signature_version=UNSIGNED, retries={"mode": "standard", "max_attempts": 3}, connect_timeout=3, read_timeout=15))


def _pool_client():
    if not (aws_settings.cognito_user_pool_id and aws_settings.cognito_client_id) and _client is None:
        raise NotConfigured()
    return _client or _unsigned(aws_settings.cognito_user_pool_id.split("_", 1)[0])


async def _call(operation: str, **params) -> dict:
    method = getattr(_pool_client(), operation)
    try:
        return await asyncio.to_thread(method, **params)
    except ClientError as exc:
        error = exc.response.get("Error", {})
        raise CognitoError(error.get("Code", "Unknown"), error.get("Message", "")) from exc
    except BotoCoreError as exc:
        raise CognitoError("Unreachable", str(exc)) from exc


def _app() -> dict:
    return {"ClientId": aws_settings.cognito_client_id}


def _attributes(values: dict) -> list:
    return [{"Name": name, "Value": value} for name, value in values.items()]


async def sign_up(email: str, password: str, name: str, birthdate: str, phone: str):
    await _call("sign_up", **_app(), Username=email, Password=password, UserAttributes=_attributes(
        {"email": email, "name": name, "birthdate": birthdate, "phone_number": phone}))


async def confirm_sign_up(email: str, code: str):
    await _call("confirm_sign_up", **_app(), Username=email, ConfirmationCode=code)


async def resend_sign_up_code(email: str):
    await _call("resend_confirmation_code", **_app(), Username=email)


async def sign_in(email: str, password: str) -> str:
    """The access token for a correct password."""
    answer = await _call("initiate_auth", **_app(), AuthFlow="USER_PASSWORD_AUTH",
                         AuthParameters={"USERNAME": email, "PASSWORD": password})
    result: Optional[dict] = answer.get("AuthenticationResult")
    if result is None:
        raise CognitoError("ChallengeRequired", "This account needs a sign-in step that is not supported here.")
    return result["AccessToken"]


async def user(access_token: str) -> dict:
    """The signed-in user's attributes, as Cognito holds them now."""
    answer = await _call("get_user", AccessToken=access_token)
    return {item["Name"]: item["Value"] for item in answer["UserAttributes"]}


async def forgot_password(email: str):
    await _call("forgot_password", **_app(), Username=email)


async def reset_password(email: str, code: str, password: str):
    await _call("confirm_forgot_password", **_app(), Username=email, ConfirmationCode=code, Password=password)


async def send_phone_code(access_token: str):
    await _call("get_user_attribute_verification_code", AccessToken=access_token, AttributeName="phone_number")


async def verify_phone(access_token: str, code: str):
    await _call("verify_user_attribute", AccessToken=access_token, AttributeName="phone_number", Code=code)
