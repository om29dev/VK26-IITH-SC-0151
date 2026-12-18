"""Users, own phone, the extra call list, verification codes and the audit trail, on the test database."""
import re

import pytest
from fastapi.testclient import TestClient

from app.auth.directory import CognitoDirectory, LocalDirectory, set_directory
from app.auth.guards import auth_state
from app.aws.envelope import set_cipher
from app.db import connection
from app.notify.notifier import LogNotifier, set_notifier
from app.routers import create_call_contacts_router, create_users_router
from tests.support.access import access_app, local_cipher


class RecordingDirectory(LocalDirectory):
    def __init__(self):
        self.calls = []

    async def create(self, email, display_name, role):
        self.calls.append(("create", email, role))
        return f"sub-{email}"

    async def set_role(self, sub, role):
        self.calls.append(("role", sub, role))

    async def set_disabled(self, sub, disabled):
        self.calls.append(("disabled", sub, disabled))


@pytest.fixture
def phones():
    notifier = LogNotifier()
    set_notifier(notifier)
    set_cipher(local_cipher())
    yield notifier
    set_notifier(None)
    set_cipher(None)


@pytest.fixture
def directory():
    recording = RecordingDirectory()
    set_directory(recording)
    yield recording
    set_directory(None)


@pytest.fixture
def client(postgres, phones, directory):
    with TestClient(access_app(create_users_router(), create_call_contacts_router())) as running:
        yield running


def last_code(notifier: LogNotifier) -> str:
    return "".join(re.findall(r"\d", notifier.sent[-1][1].split("Again")[0]))


def sql(client, query, *args):
    async def run():
        async with connection.get_pool().acquire() as conn:
            return await conn.fetch(query, *args)

    return client.portal.call(run)


def test_admin_creates_lists_updates_and_disables_users(client, directory):
    me = client.get("/api/users/me").json()
    assert me["role"] == "admin" and me["user"]["display_name"] == "Local operator"

    created = client.post("/api/users", json={"display_name": " Asha ", "email": "Asha@Example.test", "role": "operator"})
    assert created.status_code == 201
    asha = created.json()["user"]
    assert asha["email"] == "asha@example.test" and asha["cognito_sub"] == "sub-asha@example.test"
    assert client.post("/api/users", json={"display_name": "Again", "email": "asha@example.test"}).status_code == 409
    assert client.post("/api/users", json={"display_name": "Bad", "email": "not-an-email"}).status_code == 422

    names = [u["display_name"] for u in client.get("/api/users").json()["users"]]
    assert names == ["Asha", "Local operator"]

    changed = client.patch(f"/api/users/{asha['id']}", json={"role": "viewer", "disabled": True}).json()["user"]
    assert changed["role"] == "viewer" and changed["disabled"] is True
    assert ("role", asha["cognito_sub"], "viewer") in directory.calls
    assert ("disabled", asha["cognito_sub"], True) in directory.calls
    assert client.patch(f"/api/users/{asha['id']}", json={}).status_code == 400
    assert client.patch("/api/users/00000000-0000-0000-0000-000000000000", json={"role": "admin"}).status_code == 404
    assert client.patch(f"/api/users/{me['user']['id']}", json={"disabled": True}).status_code == 400
    assert client.patch(f"/api/users/{me['user']['id']}", json={"role": "viewer"}).status_code == 400

    actions = [e["action"] for e in client.get("/api/users/audit").json()["entries"]]
    assert actions == ["user.disable", "user.create"]


def test_own_phone_needs_a_code_before_calls_can_be_turned_on(client, phones):
    assert client.patch("/api/users/me", json={"call_enabled": True}).status_code == 400
    assert client.post("/api/users/me/phone/resend").status_code == 400
    assert client.put("/api/users/me/phone", json={"phone": "12"}).status_code == 400

    set_phone = client.put("/api/users/me/phone", json={"phone": "98765 43210"})
    assert set_phone.status_code == 200
    user = set_phone.json()["user"]
    assert user["phone_last4"] == "3210" and user["phone_verified"] is False
    assert phones.sent[-1][0] == "+919876543210"

    assert client.post("/api/users/me/phone/confirm", json={"code": "0000000"}).status_code == 400
    assert client.post("/api/users/me/phone/resend").status_code == 200
    confirmed = client.post("/api/users/me/phone/confirm", json={"code": last_code(phones)})
    assert confirmed.status_code == 200 and confirmed.json()["user"]["phone_verified"] is True
    assert client.patch("/api/users/me", json={"call_enabled": True}).json()["user"]["call_enabled"] is True

    stored = sql(client, "SELECT phone_cipher FROM app_user")[0]["phone_cipher"]
    assert "9876543210" not in stored
    audit = sql(client, "SELECT action, before::text, after::text FROM audit_log")
    assert all("9876543210" not in (row["before"] or "") + (row["after"] or "") for row in audit)
    assert {r["action"] for r in audit} >= {"user.phone.set", "user.phone.verify", "user.phone.verify_failed", "user.calls.on"}


def test_call_contacts_crud_and_verification(client, phones):
    added = client.post("/api/call-contacts", json={"label": "Night shift", "phone": "+91 91234 56789", "network_ids": [2, 1, 2]})
    assert added.status_code == 201
    contact = added.json()["contact"]
    assert contact["network_ids"] == [1, 2] and contact["verified"] is False and contact["phone_last4"] == "6789"
    assert "phone" not in contact and "phone_cipher" not in contact
    cid = contact["id"]

    for _ in range(5):
        assert client.post(f"/api/call-contacts/{cid}/confirm", json={"code": "999999x"}).status_code == 400
    expired = client.post(f"/api/call-contacts/{cid}/confirm", json={"code": last_code(phones)})
    assert expired.status_code == 400 and "expired" in expired.json()["detail"]

    assert client.post(f"/api/call-contacts/{cid}/resend").status_code == 200
    assert client.post(f"/api/call-contacts/{cid}/confirm", json={"code": last_code(phones)}).json()["contact"]["verified"]

    renamed = client.patch(f"/api/call-contacts/{cid}", json={"label": "Day shift", "enabled": False}).json()["contact"]
    assert renamed["label"] == "Day shift" and renamed["enabled"] is False and renamed["verified"] is True
    renumbered = client.patch(f"/api/call-contacts/{cid}", json={"phone": "9123456780"}).json()
    assert renumbered["contact"]["verified"] is False and renumbered["verification"] == "sent"
    assert client.patch(f"/api/call-contacts/{cid}", json={"network_ids": [0]}).status_code == 422

    assert [c["label"] for c in client.get("/api/call-contacts").json()["contacts"]] == ["Day shift"]
    assert client.delete(f"/api/call-contacts/{cid}").status_code == 200
    assert client.delete(f"/api/call-contacts/{cid}").status_code == 404
    assert client.patch(f"/api/call-contacts/{cid}", json={"label": "x"}).status_code == 404
    assert client.post(f"/api/call-contacts/{cid}/resend").status_code == 404
    actions = [r["action"] for r in sql(client, "SELECT action FROM audit_log ORDER BY id")]
    assert actions.count("call_contact.update") == 2 and actions[-1] == "call_contact.delete"


def test_a_failed_verification_call_is_reported(client, phones):
    async def broken(*args, **kwargs):
        raise RuntimeError("no route")

    phones.call = broken
    response = client.post("/api/call-contacts", json={"label": "X", "phone": "9123456789"})
    assert response.status_code == 502


def test_without_an_encryption_key_numbers_are_refused(client, monkeypatch):
    from app.aws import envelope

    set_cipher(None)
    monkeypatch.setattr(envelope, "aws_settings", type("S", (), {"kms_key_id": "", "local_data_key": ""})())
    assert client.post("/api/call-contacts", json={"label": "X", "phone": "9123456789"}).status_code == 503


def test_viewers_manage_only_themselves_behind_the_alb(client, phones):
    from app.auth.alb import AlbIdentityVerifier
    from tests.support.access import AlbSigner, FakeJwks
    from tests.test_auth import config, headers, key_server

    signer = AlbSigner()
    auth_state.configure("alb", AlbIdentityVerifier(config(), http=key_server(signer, []), jwks=FakeJwks(signer)))
    try:
        viewer = headers(signer, "viewer-1", ["viewer"])
        assert client.get("/api/users/me", headers=viewer).json()["user"]["role"] == "viewer"
        assert client.put("/api/users/me/phone", json={"phone": "9123456789"}, headers=viewer).status_code == 200
        assert client.get("/api/users", headers=viewer).status_code == 403
        assert client.get("/api/call-contacts", headers=viewer).status_code == 403
        assert client.get("/api/users").status_code == 401
        admin = headers(signer, "admin-1", ["admin"])
        assert client.get("/api/users", headers=admin).status_code == 200
        # Disabling takes effect on the next request
        target = [u for u in client.get("/api/users", headers=admin).json()["users"] if u["cognito_sub"] == "viewer-1"][0]
        client.patch(f"/api/users/{target['id']}", json={"disabled": True}, headers=admin)
        assert client.get("/api/users/me", headers=viewer).status_code == 403
    finally:
        auth_state.configure("off")


def test_without_a_database_the_routes_say_so(phones, directory):
    with TestClient(create_app_without_db()) as client:
        assert client.get("/api/users").status_code == 503


def create_app_without_db():
    from fastapi import FastAPI

    app = FastAPI()
    app.include_router(create_users_router())
    return app


def test_cognito_directory_calls_the_admin_apis():
    import asyncio

    import boto3
    from botocore.stub import Stubber

    cognito = boto3.client("cognito-idp", region_name="ap-south-1", aws_access_key_id="x", aws_secret_access_key="x")
    pool = "ap-south-1_TestPool1"
    directory = CognitoDirectory(pool, client=cognito)
    with Stubber(cognito) as stub:
        stub.add_response("admin_create_user", {"User": {"Username": "asha@example.test", "Attributes": [{"Name": "sub", "Value": "s-1"}]}},
                          {"UserPoolId": pool, "Username": "asha@example.test", "DesiredDeliveryMediums": ["EMAIL"],
                           "UserAttributes": [{"Name": "email", "Value": "asha@example.test"},
                                              {"Name": "email_verified", "Value": "true"}, {"Name": "name", "Value": "Asha"}]})
        stub.add_response("admin_add_user_to_group", {}, {"UserPoolId": pool, "Username": "asha@example.test", "GroupName": "operator"})
        stub.add_response("admin_remove_user_from_group", {}, {"UserPoolId": pool, "Username": "s-1", "GroupName": "operator"})
        stub.add_response("admin_remove_user_from_group", {}, {"UserPoolId": pool, "Username": "s-1", "GroupName": "admin"})
        stub.add_response("admin_add_user_to_group", {}, {"UserPoolId": pool, "Username": "s-1", "GroupName": "viewer"})
        stub.add_response("admin_disable_user", {}, {"UserPoolId": pool, "Username": "s-1"})
        stub.add_response("admin_user_global_sign_out", {}, {"UserPoolId": pool, "Username": "s-1"})
        stub.add_response("admin_enable_user", {}, {"UserPoolId": pool, "Username": "s-1"})

        async def flow():
            assert await directory.create("asha@example.test", "Asha", "operator") == "s-1"
            await directory.set_role("s-1", "viewer")
            await directory.set_disabled("s-1", True)
            await directory.set_disabled("s-1", False)
            await directory.set_role(None, "viewer")

        asyncio.run(flow())
        stub.assert_no_pending_responses()


def test_passkey_registration_feeds_the_sign_in_challenge(client, monkeypatch):
    import hashlib
    import json
    import struct

    import cbor2
    from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

    from lambdas import auth_challenge
    from tests.test_lambdas import ORIGIN, RP_ID, SoftwareAuthenticator

    monkeypatch.setenv("WEBAUTHN_RP_ID", RP_ID)
    monkeypatch.setenv("WEBAUTHN_ORIGIN", ORIGIN)
    device = SoftwareAuthenticator()

    def attest(challenge: str, origin: str = ORIGIN) -> dict:
        client_data = json.dumps({"type": "webauthn.create", "challenge": challenge, "origin": origin}).encode()
        attested = bytes(16) + struct.pack(">H", len(device.credential_id)) + device.credential_id + device.cose
        auth_data = hashlib.sha256(RP_ID.encode()).digest() + bytes([0x45]) + struct.pack(">I", 0) + attested
        cid = bytes_to_base64url(device.credential_id)
        return {"id": cid, "rawId": cid, "type": "public-key", "clientExtensionResults": {},
                "response": {"clientDataJSON": bytes_to_base64url(client_data), "transports": ["internal"],
                             "attestationObject": bytes_to_base64url(cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth_data}))}}

    assert client.post("/api/users/me/passkeys", json={}).status_code == 400, "no ceremony started"
    options = client.post("/api/users/me/passkeys/options").json()
    assert options["rp"]["id"] == RP_ID and options["authenticatorSelection"]["userVerification"] == "required"
    assert client.post("/api/users/me/passkeys", json=attest(options["challenge"], "https://evil.example")).status_code == 400
    options = client.post("/api/users/me/passkeys/options").json()
    added = client.post("/api/users/me/passkeys", json=attest(options["challenge"]))
    assert added.status_code == 201
    passkey_id = added.json()["passkey"]["id"]
    assert [p["id"] for p in client.get("/api/users/me/passkeys").json()["passkeys"]] == [passkey_id]
    assert base64url_to_bytes(client.post("/api/users/me/passkeys/options").json()["excludeCredentials"][0]["id"]) == device.credential_id

    store = auth_challenge.PostgresCredentialStore()
    event = {"request": {"userAttributes": {"sub": "local-dev"}}, "response": {}}
    created = client.portal.call(auth_challenge.create, event, store, RP_ID)["response"]
    challenge = created["privateChallengeParameters"]["challenge"]
    answer = {"request": {"userAttributes": {"sub": "local-dev"}, "privateChallengeParameters": {"challenge": challenge},
                          "challengeAnswer": device.assert_(challenge)}, "response": {}}
    assert client.portal.call(auth_challenge.verify, answer, store, RP_ID, [ORIGIN])["response"]["answerCorrect"] is True
    assert client.get("/api/users/me/passkeys").json()["passkeys"][0]["last_used_at"]

    assert client.delete("/api/users/me/passkeys/zz").status_code == 404
    assert client.delete(f"/api/users/me/passkeys/{passkey_id}").status_code == 200
    assert client.get("/api/users/me/passkeys").json()["passkeys"] == []
