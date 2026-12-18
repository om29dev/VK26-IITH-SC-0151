"""
Role checks as FastAPI dependencies.

``require_role`` guards routes written with auth in mind. ``enforce_route_policy``
is installed once on the app and covers the routers that predate auth, by
mapping method and route template to the weakest role allowed to use it.
"""
import logging
import re
import time
from typing import Annotated, Dict, Optional, Tuple

from fastapi import Depends, HTTPException, WebSocketException, status
from starlette.requests import HTTPConnection

from app.core.config import settings

from .alb import AlbIdentityVerifier, AuthError
from .session import SESSION_COOKIE, session_principal
from .principal import ADMIN, LOCAL_PRINCIPAL, OPERATOR, VIEWER, Principal
from .repo import DatabaseUnavailable

logger = logging.getLogger("auth")

OIDC_DATA_HEADER = "x-amzn-oidc-data"
ACCESS_TOKEN_HEADER = "x-amzn-oidc-accesstoken"
PUBLIC = "public"

# First match wins. Anything not listed: GET is viewer, every other method admin.
ROUTE_POLICY: Tuple[Tuple[str, re.Pattern, str], ...] = tuple(
    (methods, re.compile(pattern), role) for methods, pattern, role in (
        ("GET", r"^/api/health$", PUBLIC),
        ("*", r"^/api/auth/", PUBLIC),
        ("*", r"^/api/users/me(/.*)?$", VIEWER),
        ("*", r"^/api/(users|call-contacts)(/.*)?$", ADMIN),
        ("POST", r"^/api/alerts/reset$", ADMIN),
        ("POST PATCH", r"^/api/alerts(/.*)?$", OPERATOR),
        ("POST", r"^/api/ai/chat$", OPERATOR),
        ("POST", r"^/api/(stream|mqtt/config|ports/config|telemetry/db-config|telemetry/reset|forecast/thresholds)$", ADMIN),
        ("POST PATCH PUT DELETE", r"^/api/(nodes|networks)(/.*)?$", ADMIN),
        ("GET WEBSOCKET", r".*", VIEWER),
    )
)


class AuthState:
    def __init__(self):
        self.mode = settings.AUTH_MODE
        self._verifier: Optional[AlbIdentityVerifier] = None
        self._disabled_cache: Dict[str, Tuple[float, bool]] = {}

    def configure(self, mode: str, verifier: Optional[AlbIdentityVerifier] = None):
        if mode not in ("off", "cognito", "alb"):
            raise ValueError(f"AUTH_MODE must be 'off', 'cognito' or 'alb', not '{mode}'.")
        self.mode = mode
        self._verifier = verifier
        self._disabled_cache.clear()

    @property
    def verifier(self) -> AlbIdentityVerifier:
        if self._verifier is None:
            from app.aws.settings import aws_settings

            self._verifier = AlbIdentityVerifier(aws_settings)
        return self._verifier

    def forget(self, sub: Optional[str]):
        self._disabled_cache.pop(sub or "", None)

    async def is_disabled(self, sub: str) -> bool:
        """A disabled user is refused at once, even while their ALB session cookie is still valid."""
        now = time.monotonic()
        cached = self._disabled_cache.get(sub)
        if cached and now - cached[0] < 30:
            return cached[1]
        from .repo import user_is_disabled

        disabled = await user_is_disabled(sub)
        self._disabled_cache[sub] = (now, disabled)
        return disabled


auth_state = AuthState()


def required_role(method: str, path: str) -> str:
    for methods, pattern, role in ROUTE_POLICY:
        if (methods == "*" or method in methods.split()) and pattern.match(path):
            return role
    return VIEWER if method in ("GET", "HEAD", "OPTIONS") else ADMIN


def _deny(conn: HTTPConnection, code: int, detail: str):
    if conn.scope.get("type") == "websocket":
        raise WebSocketException(code=status.WS_1008_POLICY_VIOLATION, reason=detail)
    raise HTTPException(status_code=code, detail=detail)


async def current_principal(conn: HTTPConnection) -> Principal:
    cached = conn.scope.get("niriksha_principal")
    if cached is not None:
        return cached
    if auth_state.mode == "off":
        principal = LOCAL_PRINCIPAL
    elif auth_state.mode == "cognito":
        try:
            principal = await session_principal(conn.cookies.get(SESSION_COOKIE))
        except DatabaseUnavailable as exc:
            _deny(conn, status.HTTP_503_SERVICE_UNAVAILABLE, str(exc))
        if principal is None:
            _deny(conn, status.HTTP_401_UNAUTHORIZED, "Sign in required.")
    else:
        try:
            principal = await auth_state.verifier.principal(
                conn.headers.get(OIDC_DATA_HEADER), conn.headers.get(ACCESS_TOKEN_HEADER))
        except AuthError as exc:
            logger.info(f"Refused {conn.url.path}: {exc}")
            _deny(conn, status.HTTP_401_UNAUTHORIZED, "Sign in required.")
        if principal.role is None or await auth_state.is_disabled(principal.sub):
            _deny(conn, status.HTTP_403_FORBIDDEN, "This account has no access.")
    conn.scope["niriksha_principal"] = principal
    return principal


def require_role(role: str):
    async def guard(conn: HTTPConnection, principal: Annotated[Principal, Depends(current_principal)]) -> Principal:
        if not principal.has(role):
            _deny(conn, status.HTTP_403_FORBIDDEN, f"This needs the {role} role.")
        return principal

    guard.__name__ = f"require_{role}"
    return guard


CurrentUser = Annotated[Principal, Depends(current_principal)]
AdminUser = Annotated[Principal, Depends(require_role(ADMIN))]


async def enforce_route_policy(conn: HTTPConnection):
    route = conn.scope.get("route")
    path = getattr(route, "path", conn.url.path)
    method = "WEBSOCKET" if conn.scope.get("type") == "websocket" else conn.scope.get("method", "GET")
    role = required_role(method, path)
    if role == PUBLIC:
        return
    principal = await current_principal(conn)
    if not principal.has(role):
        _deny(conn, status.HTTP_403_FORBIDDEN, f"This needs the {role} role.")
