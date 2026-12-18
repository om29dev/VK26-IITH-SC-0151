"""
Verification of the identity the internal ALB passes to the API.

The ALB signs ``x-amzn-oidc-data`` with ES256 using a regional key looked up by
``kid``; the header also names the signing load balancer and the expiry. The
payload holds the user-info claims, which do not include Cognito groups, so the
groups are read from the Cognito access token in ``x-amzn-oidc-accesstoken``.
That header is not signed by the ALB, but the token itself is signed by Cognito
and is checked here against the user pool's JWKS and the verified ``sub``.
"""
import asyncio
import re
import time
from typing import Any, Callable, Dict, List, Optional

import httpx
import jwt
from jwt import PyJWKClient

from app.aws.settings import AwsSettings

from .principal import Principal, role_from_groups

_KID = re.compile(r"^[A-Za-z0-9-]{1,128}$")
_ALB_ARN = re.compile(r"^arn:aws[a-z-]*:elasticloadbalancing:([a-z0-9-]+):\d{12}:loadbalancer/app/")
LEEWAY_SEC = 30


class AuthError(Exception):
    """The request did not carry a valid identity."""


KeyFetcher = Callable[[str], Any]


class AlbIdentityVerifier:
    def __init__(self, config: AwsSettings, http: Optional[httpx.AsyncClient] = None,
                 jwks: Optional[PyJWKClient] = None, clock: Callable[[], float] = time.time):
        if not config.alb_arns:
            raise AuthError("AUTH_MODE=alb needs ALB_ARN (the load balancers allowed to sign).")
        self.config = config
        self._http = http
        self._keys: Dict[str, str] = {}
        self._lock = asyncio.Lock()
        self._clock = clock
        self._jwks = jwks
        if self._jwks is None and config.cognito_user_pool_id:
            self._jwks = PyJWKClient(self.issuer + "/.well-known/jwks.json", cache_keys=True, lifespan=3600)

    @property
    def issuer(self) -> str:
        pool = self.config.cognito_user_pool_id
        region = pool.split("_", 1)[0] if "_" in pool else self.config.region
        return f"https://cognito-idp.{region}.amazonaws.com/{pool}"

    async def _public_key(self, region: str, kid: str) -> str:
        if kid in self._keys:
            return self._keys[kid]
        async with self._lock:
            if kid not in self._keys:
                url = self.config.alb_key_url.format(region=region, kid=kid)
                client = self._http or httpx.AsyncClient(timeout=5.0)
                try:
                    resp = await client.get(url)
                finally:
                    if self._http is None:
                        await client.aclose()
                if resp.status_code != 200:
                    raise AuthError(f"ALB public key {kid} is not available (HTTP {resp.status_code}).")
                self._keys[kid] = resp.text
        return self._keys[kid]

    async def verify_oidc_data(self, token: str) -> Dict[str, Any]:
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError as exc:
            raise AuthError("Malformed identity token.") from exc
        if header.get("alg") != "ES256":
            raise AuthError("Identity token is not signed with ES256.")
        signer = str(header.get("signer", ""))
        if signer not in self.config.alb_arns:
            raise AuthError("Identity token was signed by an unexpected load balancer.")
        match = _ALB_ARN.match(signer)
        kid = str(header.get("kid", ""))
        if not match or not _KID.match(kid):
            raise AuthError("Identity token header is malformed.")
        try:
            expires = float(header.get("exp"))
        except (TypeError, ValueError) as exc:
            raise AuthError("Identity token has no expiry.") from exc
        if expires + LEEWAY_SEC < self._clock():
            raise AuthError("Identity token has expired.")

        key = await self._public_key(match.group(1), kid)
        try:
            claims = jwt.decode(token, key, algorithms=["ES256"], options={"verify_aud": False}, leeway=LEEWAY_SEC)
        except jwt.PyJWTError as exc:
            raise AuthError("Identity token signature is not valid.") from exc
        if not claims.get("sub"):
            raise AuthError("Identity token has no subject.")
        return claims

    def _verify_access_token(self, token: str, sub: str) -> List[str]:
        signing_key = self._jwks.get_signing_key_from_jwt(token)
        claims = jwt.decode(token, signing_key.key, algorithms=["RS256"], issuer=self.issuer,
                            options={"verify_aud": False, "require": ["exp", "iss", "sub"]}, leeway=LEEWAY_SEC)
        if claims.get("token_use") != "access":
            raise AuthError("Access token has the wrong token_use.")
        if self.config.cognito_client_id and claims.get("client_id") != self.config.cognito_client_id:
            raise AuthError("Access token was issued to another app client.")
        if claims["sub"] != sub:
            raise AuthError("Access token belongs to a different user.")
        groups = claims.get("cognito:groups") or []
        return [groups] if isinstance(groups, str) else list(groups)

    async def principal(self, oidc_data: Optional[str], access_token: Optional[str]) -> Principal:
        if not oidc_data:
            raise AuthError("Not signed in.")
        claims = await self.verify_oidc_data(oidc_data)
        groups = claims.get("cognito:groups") or []
        groups = [groups] if isinstance(groups, str) else list(groups)
        if self._jwks is not None:
            if not access_token:
                raise AuthError("Access token missing.")
            try:
                groups = await asyncio.to_thread(self._verify_access_token, access_token, claims["sub"])
            except (jwt.PyJWTError, KeyError) as exc:
                raise AuthError("Access token is not valid.") from exc
        return Principal(
            sub=str(claims["sub"]),
            role=role_from_groups(groups),
            name=str(claims.get("name") or claims.get("preferred_username") or claims.get("username") or ""),
            email=str(claims.get("email") or ""),
            groups=groups,
        )
