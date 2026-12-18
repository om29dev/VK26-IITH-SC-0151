"""
Where accounts live. Locally the app_user table is the whole story; in AWS the
Cognito user pool holds the login, MFA and group (role), and the API mirrors it.
"""
import asyncio
import logging
from typing import Optional, Protocol

from app.aws.clients import aws_client
from app.aws.settings import aws_settings
from app.core.config import settings

from .principal import ROLES

logger = logging.getLogger("auth.directory")


class UserDirectory(Protocol):
    async def create(self, email: str, display_name: str, role: str) -> Optional[str]:
        """Returns the identity provider's subject for the new user, if there is one."""

    async def set_role(self, sub: Optional[str], role: str): ...

    async def set_disabled(self, sub: Optional[str], disabled: bool): ...


class LocalDirectory:
    async def create(self, email: str, display_name: str, role: str) -> Optional[str]:
        return None

    async def set_role(self, sub: Optional[str], role: str):
        return None

    async def set_disabled(self, sub: Optional[str], disabled: bool):
        return None


class CognitoDirectory:
    """Admin-created users only (self sign-up is off). Cognito emails the temporary password."""

    def __init__(self, user_pool_id: str, client=None):
        self.pool_id = user_pool_id
        self._client = client

    @property
    def client(self):
        if self._client is None:
            self._client = aws_client("cognito-idp")
        return self._client

    def _create(self, email: str, display_name: str, role: str) -> str:
        resp = self.client.admin_create_user(
            UserPoolId=self.pool_id,
            Username=email,
            UserAttributes=[
                {"Name": "email", "Value": email},
                {"Name": "email_verified", "Value": "true"},
                {"Name": "name", "Value": display_name},
            ],
            DesiredDeliveryMediums=["EMAIL"],
        )
        attributes = {a["Name"]: a["Value"] for a in resp["User"].get("Attributes", [])}
        username = resp["User"]["Username"]
        self.client.admin_add_user_to_group(UserPoolId=self.pool_id, Username=username, GroupName=role)
        return attributes.get("sub", username)

    def _set_role(self, sub: str, role: str):
        for other in ROLES:
            if other != role:
                self.client.admin_remove_user_from_group(UserPoolId=self.pool_id, Username=sub, GroupName=other)
        self.client.admin_add_user_to_group(UserPoolId=self.pool_id, Username=sub, GroupName=role)

    def _set_disabled(self, sub: str, disabled: bool):
        if disabled:
            self.client.admin_disable_user(UserPoolId=self.pool_id, Username=sub)
            # Refresh tokens stop working at once; the API also refuses disabled users itself
            self.client.admin_user_global_sign_out(UserPoolId=self.pool_id, Username=sub)
        else:
            self.client.admin_enable_user(UserPoolId=self.pool_id, Username=sub)

    async def create(self, email: str, display_name: str, role: str) -> Optional[str]:
        return await asyncio.to_thread(self._create, email, display_name, role)

    async def set_role(self, sub: Optional[str], role: str):
        if sub:
            await asyncio.to_thread(self._set_role, sub, role)

    async def set_disabled(self, sub: Optional[str], disabled: bool):
        if sub:
            await asyncio.to_thread(self._set_disabled, sub, disabled)


_directory: Optional[UserDirectory] = None


def get_directory() -> UserDirectory:
    global _directory
    if _directory is None:
        if settings.AUTH_MODE == "alb" and aws_settings.cognito_user_pool_id:
            _directory = CognitoDirectory(aws_settings.cognito_user_pool_id)
        else:
            _directory = LocalDirectory()
    return _directory


def set_directory(directory: Optional[UserDirectory]):
    global _directory
    _directory = directory
