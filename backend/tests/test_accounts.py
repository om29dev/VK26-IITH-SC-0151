"""Register, confirm the email and mobile number, sign in, sign out and reset a password through Cognito."""
import base64

import httpx
import pytest

from app import main
from app.auth import cognito, session
from app.auth.guards import auth_state
from app.aws.envelope import EnvelopeCipher, LocalKeyWrapper, set_cipher
from app.db.connection import get_pool
from tests.support.cognito import FakeCognito

EMAIL = "asha@example.test"
PASSWORD = "first-password"
PHONE = "+919876543210"


@pytest.fixture
def users(monkeypatch):
    fake = FakeCognito()
    monkeypatch.setattr(session, "_secret", "test-signing-secret-long-enough-for-hs256")  # gitleaks:allow
    previous = auth_state.mode
    auth_state.configure("cognito")
    session._sessions.clear()
    cognito.set_client(fake)
    set_cipher(EnvelopeCipher(LocalKeyWrapper(base64.b64encode(bytes(32)).decode())))
    yield fake
    cognito.set_client(None)
    set_cipher(None)
    auth_state.configure(previous)


def run_client(db, steps):
    async def body():
        async with get_pool().acquire() as conn:
            await conn.execute("TRUNCATE app_user CASCADE")
        transport = httpx.ASGITransport(app=main.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            await steps(client)

    db(body)


def details(**changes) -> dict:
    return {"name": "Asha", "email": EMAIL, "phone": "98765 43210", "birthdate": "1990-05-17",
            "password": PASSWORD, "confirm_password": PASSWORD, **changes}


async def confirm(client, users, code=None, password=PASSWORD):
    body = {"email": EMAIL, "password": password, "code": code or users.emails[-1][1]}
    return await client.post("/api/auth/register/confirm", json=body)


async def register(client, users):
    assert (await client.post("/api/auth/register", json=details())).status_code == 202
    return await confirm(client, users)


async def phone_row():
    async with get_pool().acquire() as conn:
        return await conn.fetchrow("SELECT birthdate, phone_cipher, phone_last4, phone_verified FROM app_user")


def test_the_emailed_code_opens_the_account_and_the_texted_one_verifies_the_number(db, users):
    async def steps(client):
        assert (await client.get("/api/nodes")).status_code == 401
        for field in details():
            partial = {k: v for k, v in details().items() if k != field}
            assert (await client.post("/api/auth/register", json=partial)).status_code == 422, field
        for wrong in (details(confirm_password="another-password"), details(birthdate="2999-01-01")):
            assert (await client.post("/api/auth/register", json=wrong)).status_code == 422
        assert (await client.post("/api/auth/register", json=details(phone="123"))).status_code == 400
        assert users.users == {}

        assert (await client.post("/api/auth/register", json=details())).status_code == 202
        assert users.users[EMAIL]["attributes"]["phone_number"] == PHONE
        assert (await confirm(client, users, code="000000")).status_code == 400

        done = await confirm(client, users)
        assert done.json() == {"user": {"name": "Asha", "email": EMAIL}, "sms": "sent"}
        assert "httponly" in done.headers["set-cookie"].lower()
        assert (await client.get("/api/users")).status_code == 200, "every account has the same access"
        row = await phone_row()
        assert str(row["birthdate"]) == "1990-05-17" and not row["phone_verified"]
        assert row["phone_last4"] == "3210" and PHONE not in row["phone_cipher"]

        assert (await client.post("/api/auth/register/phone/verify", json={"code": "000000"})).status_code == 400
        assert (await client.post("/api/auth/register/phone/send", json={})).json() == {"sms": "sent"}
        verified = await client.post("/api/auth/register/phone/verify", json={"code": users.texts[-1][1]})
        assert verified.status_code == 200
        assert (await phone_row())["phone_verified"]

        await client.post("/api/auth/logout")
        assert (await client.get("/api/auth/session")).json() == {"mode": "cognito", "user": None}
        login = await client.post("/api/auth/login", json={"email": EMAIL.upper(), "password": PASSWORD})
        assert login.status_code == 200
        assert "max-age" in login.headers["set-cookie"].lower()
        assert (await client.get("/api/nodes")).status_code == 200

        # Unticked "remember me": the cookie ends with the browser session
        await client.post("/api/auth/logout")
        brief = await client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD, "remember": False})
        assert brief.status_code == 200
        cookie = brief.headers["set-cookie"].lower()
        assert session.SESSION_COOKIE in cookie and "max-age" not in cookie and "expires" not in cookie
        assert (await client.get("/api/nodes")).status_code == 200

    run_client(db, steps)


def test_registration_still_works_when_no_text_can_be_sent(db, users):
    async def steps(client):
        users.sms_blocked = True
        assert (await register(client, users)).json()["sms"] == "unavailable"
        assert (await client.get("/api/nodes")).status_code == 200

    run_client(db, steps)


def test_a_reset_changes_the_password_and_ends_old_sessions(db, users):
    async def steps(client):
        await register(client, users)
        old_cookie = client.cookies[session.SESSION_COOKIE]
        assert (await client.post("/api/auth/forgot", json={"email": EMAIL})).status_code == 202
        reset = await client.post("/api/auth/reset", json={"email": EMAIL, "code": users.emails[-1][1], "password": "second-password"})
        assert reset.status_code == 200
        client.cookies.clear()
        stale = await client.get("/api/nodes", headers={"cookie": f"{session.SESSION_COOKIE}={old_cookie}"})
        assert stale.status_code == 401
        assert (await client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD})).status_code == 401
        assert (await client.post("/api/auth/login", json={"email": EMAIL, "password": "second-password"})).status_code == 200

    run_client(db, steps)


def test_known_and_unknown_addresses_look_alike(db, users):
    async def steps(client):
        assert (await client.post("/api/auth/forgot", json={"email": "nobody@example.test"})).status_code == 202
        assert users.emails == []
        await register(client, users)
        sent = len(users.emails)
        assert (await client.post("/api/auth/register", json=details())).status_code == 202
        assert len(users.emails) == sent

    run_client(db, steps)


def test_an_unconfirmed_account_gets_a_new_code_and_cannot_be_claimed_with_another_password(db, users):
    async def steps(client):
        await client.post("/api/auth/register", json=details(password="squatter-pass", confirm_password="squatter-pass"))
        await client.post("/api/auth/register", json=details())
        assert len(users.emails) == 2
        refused = await confirm(client, users)
        assert refused.status_code == 409 and "Forgot password" in refused.json()["detail"]
        assert (await client.get("/api/nodes")).status_code == 401

        users.users[EMAIL]["confirmed"] = False
        login = await client.post("/api/auth/login", json={"email": EMAIL, "password": "squatter-pass"})
        assert login.status_code == 409
        assert len(users.emails) == 3

    run_client(db, steps)


def test_an_account_an_admin_added_keeps_its_row_and_a_disabled_one_is_refused(db, users):
    async def steps(client):
        async with get_pool().acquire() as conn:
            added = await conn.fetchval(
                "INSERT INTO app_user (email, display_name, role) VALUES ($1, 'Asha K', 'viewer') RETURNING id", EMAIL)
        assert (await register(client, users)).json()["user"]["name"] == "Asha K"
        async with get_pool().acquire() as conn:
            assert await conn.fetchval("SELECT id FROM app_user") == added
            await conn.execute("UPDATE app_user SET disabled = TRUE")
        assert (await client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD})).status_code == 403

    run_client(db, steps)


def test_sign_in_says_when_the_pool_is_not_configured(db, users, monkeypatch):
    async def steps(client):
        cognito.set_client(None)
        monkeypatch.setattr(cognito.aws_settings, "cognito_user_pool_id", "")
        answer = await client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD})
        assert answer.status_code == 503 and "COGNITO_USER_POOL_ID" in answer.json()["detail"]

    run_client(db, steps)
