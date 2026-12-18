"""ALB identity verification, role mapping, the route policy and CORS."""
import asyncio

import httpx
import pytest
from fastapi import APIRouter, Depends, FastAPI, WebSocket
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app import main
from app.auth.alb import AlbIdentityVerifier, AuthError
from app.auth.guards import auth_state, enforce_route_policy, required_role
from app.auth.principal import LOCAL_PRINCIPAL, Principal, role_from_groups
from app.aws.settings import AwsSettings
from tests.support.access import ALB_ARN, CLIENT_ID, POOL_ID, AlbSigner, FakeJwks

OTHER_ALB = "arn:aws:elasticloadbalancing:ap-south-1:123456789012:loadbalancer/app/someone-else/1111111111111111"


def config(**overrides) -> AwsSettings:
    values = dict(region="ap-south-1", alb_arns=[ALB_ARN], cognito_user_pool_id=POOL_ID, cognito_client_id=CLIENT_ID)
    return AwsSettings(**{**values, **overrides})


def key_server(signer: AlbSigner, calls: list):
    def handle(request: httpx.Request):
        calls.append(str(request.url))
        if request.url.path.endswith(signer.kid):
            return httpx.Response(200, text=signer.public_pem)
        return httpx.Response(404)

    return httpx.AsyncClient(transport=httpx.MockTransport(handle))


@pytest.fixture
def signer():
    return AlbSigner()


@pytest.fixture
def verifier(signer):
    calls = []
    built = AlbIdentityVerifier(config(), http=key_server(signer, calls), jwks=FakeJwks(signer))
    built.key_calls = calls
    return built


def principal(verifier, data, access=None):
    return asyncio.run(verifier.principal(data, access))


def test_a_valid_alb_token_and_access_token_give_the_strongest_group(verifier, signer):
    who = principal(verifier, signer.oidc_data("u-1"), signer.access_token("u-1", ["viewer", "operator"]))
    assert who == Principal(sub="u-1", role="operator", name="User u-1", email="u-1@example.test", groups=["viewer", "operator"])
    assert verifier.key_calls == [f"https://public-keys.auth.elb.ap-south-1.amazonaws.com/{signer.kid}"]
    principal(verifier, signer.oidc_data("u-1"), signer.access_token("u-1", "admin"))
    assert len(verifier.key_calls) == 1, "the public key is cached by kid"


def test_unpadded_tokens_verify_too(verifier, signer):
    assert principal(verifier, signer.oidc_data("u-2", padded=False), signer.access_token("u-2", ["admin"])).role == "admin"


@pytest.mark.parametrize("problem", ["missing", "garbage", "wrong signer", "expired", "forged", "bad kid", "hs256"])
def test_bad_identity_tokens_are_refused(verifier, signer, problem):
    other = AlbSigner(kid=signer.kid)
    token = {
        "missing": None,
        "garbage": "not-a-jwt",
        "wrong signer": signer.oidc_data("u", signer=OTHER_ALB),
        "expired": signer.oidc_data("u", exp_offset=-600),
        "forged": other.oidc_data("u"),
        "bad kid": AlbSigner(kid="../../etc/passwd").oidc_data("u"),
        "hs256": __import__("jwt").encode({"sub": "u"}, "secret-key-long-enough-for-hmac", algorithm="HS256",
                                          headers={"signer": ALB_ARN, "kid": signer.kid, "exp": 9999999999}),
    }[problem]
    with pytest.raises(AuthError):
        principal(verifier, token, signer.access_token("u", ["admin"]))


@pytest.mark.parametrize("problem", ["missing", "other user", "id token", "other client", "forged"])
def test_bad_access_tokens_are_refused(verifier, signer, problem):
    access = {
        "missing": None,
        "other user": signer.access_token("someone-else", ["admin"]),
        "id token": signer.access_token("u", ["admin"], token_use="id"),
        "other client": signer.access_token("u", ["admin"], client_id="another-app"),
        "forged": AlbSigner().access_token("u", ["admin"]),
    }[problem]
    with pytest.raises(AuthError):
        principal(verifier, signer.oidc_data("u"), access)


def test_unknown_key_and_missing_alb_configuration(signer):
    lonely = AlbIdentityVerifier(config(cognito_user_pool_id=""), http=key_server(AlbSigner(kid="other-kid"), []))
    with pytest.raises(AuthError, match="public key"):
        principal(lonely, signer.oidc_data("u"))
    with pytest.raises(AuthError, match="ALB_ARN"):
        AlbIdentityVerifier(config(alb_arns=[]))


def test_without_a_user_pool_groups_come_from_the_signed_claims(signer):
    plain = AlbIdentityVerifier(config(cognito_user_pool_id=""), http=key_server(signer, []))
    assert principal(plain, signer.oidc_data("u", extra={"cognito:groups": ["admin"]})).role == "admin"
    assert principal(plain, signer.oidc_data("u")).role is None


def test_roles_rank_admin_over_operator_over_viewer():
    assert role_from_groups(["viewer", "admin", "operators-vpn"]) == "admin"
    assert role_from_groups(["unrelated"]) is None
    assert LOCAL_PRINCIPAL.has("admin") and LOCAL_PRINCIPAL.label == "Local operator"
    assert Principal(sub="s", role="viewer").has("viewer") and not Principal(sub="s", role="viewer").has("operator")
    assert Principal(sub="s", role=None).label == "s"


@pytest.mark.parametrize("method, path, role", [
    ("GET", "/api/health", "public"),
    ("GET", "/api/telemetry/recent", "viewer"),
    ("WEBSOCKET", "/ws", "viewer"),
    ("POST", "/api/alerts/{alert_id}/assign", "operator"),
    ("PATCH", "/api/alerts/{alert_id}/status", "operator"),
    ("POST", "/api/alerts/resolve-all", "operator"),
    ("POST", "/api/alerts/reset", "admin"),
    ("POST", "/api/ai/chat", "operator"),
    ("POST", "/api/stream", "admin"),
    ("POST", "/api/mqtt/config", "admin"),
    ("POST", "/api/ports/config", "admin"),
    ("POST", "/api/telemetry/db-config", "admin"),
    ("POST", "/api/telemetry/reset", "admin"),
    ("POST", "/api/forecast/thresholds", "admin"),
    ("PATCH", "/api/nodes/{uid}", "admin"),
    ("DELETE", "/api/nodes/{uid}", "admin"),
    ("PUT", "/api/nodes/layout", "admin"),
    ("PATCH", "/api/networks/{number}", "admin"),
    ("GET", "/api/users", "admin"),
    ("GET", "/api/call-contacts", "admin"),
    ("PUT", "/api/users/me/phone", "viewer"),
    ("POST", "/api/something-new", "admin"),
])
def test_route_policy(method, path, role):
    assert required_role(method, path) == role


def test_every_route_of_the_app_has_a_policy():
    """A new write route that nobody classified falls to admin, never to anyone."""
    paths = main.app.openapi()["paths"]
    assert "/api/users" in paths and "/api/call-contacts/{contact_id}/confirm" in paths
    for path, operations in paths.items():
        for method in operations:
            role = required_role(method.upper(), path)
            assert role in ("public", "viewer", "operator", "admin")
            if method != "get":
                assert role != "viewer" or path.startswith("/api/users/me"), path


@pytest.fixture
def alb_mode(verifier, monkeypatch):
    monkeypatch.setattr(auth_state, "is_disabled", _only_one_disabled)
    auth_state.configure("alb", verifier)
    yield
    auth_state.configure("off")


async def _only_one_disabled(sub):
    return sub == "disabled-user"


def small_app() -> FastAPI:
    app = FastAPI(dependencies=[Depends(enforce_route_policy)])
    router = APIRouter()

    @router.get("/api/health")
    async def health():
        return {"ok": True}

    @router.get("/api/telemetry/recent")
    async def recent():
        return {"data": []}

    @router.post("/api/alerts/{alert_id}/assign")
    async def assign(alert_id: int):
        return {"id": alert_id}

    @router.post("/api/stream")
    async def stream():
        return {"stream": "serial"}

    @router.websocket("/ws")
    async def socket(ws: WebSocket):
        await ws.accept()
        await ws.send_json({"hello": True})
        await ws.close()

    app.include_router(router)
    return app


def headers(signer, sub, groups):
    return {"x-amzn-oidc-data": signer.oidc_data(sub), "x-amzn-oidc-accesstoken": signer.access_token(sub, groups)}


def test_routes_are_guarded_by_role_behind_the_alb(alb_mode, signer):
    client = TestClient(small_app())
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/telemetry/recent").status_code == 401
    viewer, operator, admin = (headers(signer, f"u-{r}", [r]) for r in ("viewer", "operator", "admin"))
    assert client.get("/api/telemetry/recent", headers=viewer).status_code == 200
    assert client.post("/api/alerts/7/assign", headers=viewer).status_code == 403
    assert client.post("/api/alerts/7/assign", headers=operator).status_code == 200
    assert client.post("/api/stream", headers=operator).status_code == 403
    assert client.post("/api/stream", headers=admin).status_code == 200
    assert client.get("/api/telemetry/recent", headers=headers(signer, "nobody", ["contractors"])).status_code == 403
    assert client.get("/api/telemetry/recent", headers=headers(signer, "disabled-user", ["admin"])).status_code == 403


def test_websocket_needs_a_signed_in_viewer(alb_mode, signer):
    client = TestClient(small_app())
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws") as ws:
            ws.receive_json()
    with client.websocket_connect("/ws", headers=headers(signer, "v", ["viewer"])) as ws:
        assert ws.receive_json() == {"hello": True}


def test_auth_off_lets_the_local_developer_do_everything():
    client = TestClient(small_app())
    assert client.post("/api/stream").status_code == 200
    with pytest.raises(ValueError):
        auth_state.configure("password-file")


def test_disabled_users_are_looked_up_once_and_forgotten_on_change(monkeypatch):
    from app.auth import repo

    lookups = []

    async def lookup(sub):
        lookups.append(sub)
        return True

    monkeypatch.setattr(repo, "user_is_disabled", lookup)
    auth_state.forget("x")
    assert asyncio.run(auth_state.is_disabled("x")) and asyncio.run(auth_state.is_disabled("x"))
    assert lookups == ["x"]
    auth_state.forget("x")
    asyncio.run(auth_state.is_disabled("x"))
    assert lookups == ["x", "x"]


def test_cors_allows_only_configured_and_loopback_origins():
    client = TestClient(main.app)
    allowed = client.options("/api/health", headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"})
    assert allowed.headers.get("access-control-allow-origin") == "http://localhost:5173"
    evil = client.options("/api/alerts/reset", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in evil.headers
    simple = client.get("/api/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in simple.headers
