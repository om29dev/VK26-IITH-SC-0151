"""Lambda handlers with event fixtures: Kinesis ingest, SQS call rounds, Cognito WebAuthn challenge."""
import asyncio
import base64
import hashlib
import json
import os
import struct

import boto3
import cbor2
import pytest
from botocore.stub import Stubber
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from webauthn.helpers import bytes_to_base64url

from app.analytics import PoleKalmanBank
from app.aws.settings import AwsSettings
from app.db import connection, nodes_repo
from app.notify.dispatcher import CallDispatcher
from lambdas import auth_challenge, call_dispatcher, ingest_worker, runtime
from lambdas.auth_challenge import StoredCredential
from lambdas.ingest_worker import IngestWorker
from lambdas.state_store import MemoryStateStore, NodeState, ValkeyStateStore, state_key
from tests.support.layouts import site
from tests.test_call_dispatch import FakePhone, _site, cipher  # noqa: F401  (fixture)

# ---- Kinesis ingest ----------------------------------------------------------


def kinesis_event(*payloads):
    records = []
    for i, payload in enumerate(payloads, start=1):
        data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        records.append({"kinesis": {"partitionKey": "1", "sequenceNumber": f"seq-{i}", "data": base64.b64encode(data).decode()},
                        "eventSource": "aws:kinesis"})
    return {"Records": records}


def reading(stream, voltage, **extra):
    return {"stream": stream, "topic": f"niriksha/{stream}/1/telemetry", "pole_id": 1, "voltage": voltage,
            "water_depth": 12.0, "is_upright": True, **extra}


async def _stored(query):
    async with connection.get_pool().acquire() as conn:
        return await conn.fetch(query)


@pytest.fixture
def placed(db):
    def run(body):
        async def with_site():
            assert await nodes_repo.save_layout(site())
            return await body()

        return db(with_site)

    return run


def test_ingest_analyses_stores_publishes_and_queues_critical_alerts(placed, monkeypatch):
    queued = []

    async def enqueue(alert, config=None):
        queued.append(alert)

    monkeypatch.setattr(ingest_worker, "enqueue_critical_alert", enqueue)
    store = MemoryStateStore(active="serial")
    worker = IngestWorker(store, default_stream="serial")

    async def body():
        result = await worker.process(kinesis_event(reading("serial", 2.0), reading("mqtt", 9.9), b"{not json",
                                                     reading("serial", 7.8)))
        assert result == {"batchItemFailures": []}
        rows = await _stored("SELECT pole_id, voltage, source FROM telemetry ORDER BY id")
        alerts = await _stored("SELECT pole_id, alert_type, severity, source FROM alerts")
        return rows, alerts

    rows, alerts = placed(body)
    assert [r["source"] for r in rows] == ["SERIAL:niriksha/serial/1/telemetry"] * 2, "the mqtt record was dropped"
    assert [(a["alert_type"], a["severity"], a["source"]) for a in alerts] == [("voltage_surge", "critical", "serial")]
    assert len(queued) == 1 and queued[0]["severity"] == "critical"
    published = store.published["serial"]
    assert [p["type"] for p in published] == ["telemetry", "NEW_ALERT", "telemetry"]
    assert published[-1]["node"]["uid"] == 1 and published[-1]["status"] == "CRITICAL"
    state = store.states[state_key("serial", 1)]
    assert isinstance(state, NodeState)


def test_ingest_keeps_state_between_batches_and_clears_it_on_a_stream_switch(placed, monkeypatch):
    monkeypatch.setattr(ingest_worker, "enqueue_critical_alert", lambda *a, **k: asyncio.sleep(0))
    store = MemoryStateStore(active="serial")
    worker = IngestWorker(store, default_stream="serial")

    async def body():
        await worker.process(kinesis_event(reading("serial", 1.0)))
        first = store.states[state_key("serial", 1)]
        await worker.process(kinesis_event(reading("serial", 1.2)))
        assert store.states[state_key("serial", 1)] is first
        store.active = "mqtt"
        await worker.process(kinesis_event(reading("serial", 1.0), reading("mqtt", 1.0)))
        assert state_key("serial", 1) not in store.states and state_key("mqtt", 1) in store.states
        assert await store.last_seen_stream() == "mqtt"

    placed(body)


def test_a_failing_record_stops_the_batch_so_order_is_kept(placed, monkeypatch):
    store = MemoryStateStore(active="serial")
    worker = IngestWorker(store, default_stream="serial")
    seen = []
    original = worker.analyse

    async def flaky(data, stream):
        seen.append(data["voltage"])
        if data["voltage"] == 2.0:
            raise RuntimeError("database hiccup")
        return await original(data, stream)

    monkeypatch.setattr(worker, "analyse", flaky)

    async def body():
        result = await worker.process(kinesis_event(reading("serial", 1.0), reading("serial", 2.0), reading("serial", 3.0)))
        rows = await _stored("SELECT voltage FROM telemetry")
        return result, rows

    result, rows = placed(body)
    assert result == {"batchItemFailures": [{"itemIdentifier": "seq-2"}]}
    assert seen == [1.0, 2.0] and len(rows) == 1


def test_ingest_handler_builds_one_worker(monkeypatch):
    calls = []
    monkeypatch.setattr(ingest_worker, "_worker", None)
    monkeypatch.setattr(ingest_worker, "_default_worker", lambda: type("W", (), {"process": lambda self, e: _done(calls, e)})())
    assert ingest_worker.handler({"Records": []}, None) == {"batchItemFailures": []}
    assert calls == [{"Records": []}]
    monkeypatch.setenv("WATER_WARNING_CM", "35")
    assert ingest_worker._water_limit() == 35.0
    monkeypatch.setenv("WATER_WARNING_CM", "deep")
    assert ingest_worker._water_limit() is None


async def _done(calls, event):
    calls.append(event)
    return {"batchItemFailures": []}


class FakeValkey:
    def __init__(self):
        self.data, self.channels = {}, []

    async def get(self, key):
        return self.data.get(key)

    async def set(self, key, value, ex=None):
        self.data[key] = value.encode() if isinstance(value, str) else value

    async def delete(self, *keys):
        for key in keys:
            self.data.pop(key, None)

    async def scan_iter(self, match, count):
        prefix = match.rstrip("*")
        for key in list(self.data):
            if key.startswith(prefix):
                yield key

    async def publish(self, channel, message):
        self.channels.append((channel, json.loads(message)))


def test_valkey_store_signs_state_and_rejects_tampering():
    fake = FakeValkey()
    store = ValkeyStateStore(fake, os.urandom(32))

    async def flow():
        assert await store.active_stream("serial") == "serial"
        fake.data["stream:active"] = b"mqtt"
        assert await store.active_stream("serial") == "mqtt"
        state = NodeState()
        state.kalman.filter_value(1, "voltage", 3.0)
        await store.save("mqtt", 1, state)
        loaded = await store.load("mqtt", 1)
        assert isinstance(loaded.kalman, PoleKalmanBank) and loaded is not state
        blob = bytearray(fake.data["state:mqtt:1"])
        blob[-1] ^= 1
        fake.data["state:mqtt:1"] = bytes(blob)
        assert (await store.load("mqtt", 1)).kalman is not loaded.kalman
        await store.save("serial", 2, NodeState())
        await store.clear_stream("mqtt")
        assert list(fake.data) == ["stream:active", "state:serial:2"]
        await store.mark_seen_stream("mqtt")
        assert await store.last_seen_stream() == "mqtt"
        await store.publish("mqtt", {"type": "telemetry"})
        assert fake.channels == [("packets:mqtt", {"type": "telemetry"})]

    asyncio.run(flow())
    with pytest.raises(ValueError):
        ValkeyStateStore(fake, b"short")


# ---- SQS call rounds ---------------------------------------------------------


def sqs_event(*bodies):
    return {"Records": [{"messageId": f"m{i}", "body": b if isinstance(b, str) else json.dumps(b)}
                        for i, b in enumerate(bodies, start=1)]}


def test_call_dispatcher_runs_a_round_and_schedules_the_next(db, cipher):  # noqa: F811
    sqs = boto3.client("sqs", region_name="ap-south-1", aws_access_key_id="x", aws_secret_access_key="x")
    rounds_queue = "https://sqs.ap-south-1.amazonaws.com/123456789012/call-rounds"
    phone = FakePhone()
    dispatcher = CallDispatcher(phone, AwsSettings(call_rounds_queue_url=rounds_queue, call_max_rounds=2, call_round_interval_sec=120))

    async def body():
        alert_id = await _site(cipher)
        with Stubber(sqs) as stub:
            stub.add_response("send_message", {"MessageId": "x"}, {
                "QueueUrl": rounds_queue, "MessageBody": json.dumps({"alert_id": alert_id, "round": 2}), "DelaySeconds": 120})
            result = await call_dispatcher.process(sqs_event({"alert_id": alert_id, "round": 1}, "not json"), dispatcher, sqs)
            stub.assert_no_pending_responses()
        return result

    assert db(body) == {"batchItemFailures": []}
    assert len(phone.calls) == 3


def test_call_dispatcher_reports_failed_messages(db, monkeypatch):
    async def broken(alert_id, round_no):
        raise RuntimeError("db down")

    dispatcher = CallDispatcher(FakePhone())
    monkeypatch.setattr(dispatcher, "step", broken)

    async def body():
        return await call_dispatcher.process(sqs_event({"alert_id": 1}), dispatcher)

    assert db(body) == {"batchItemFailures": [{"itemIdentifier": "m1"}]}


def test_runtime_reuses_one_loop_and_refuses_without_a_database(monkeypatch):
    async def loop_id():
        return id(asyncio.get_running_loop())

    assert runtime.run(loop_id) == runtime.run(loop_id)

    async def no_db():
        return None

    monkeypatch.setattr(connection, "get_pool", lambda: None)
    monkeypatch.setattr(connection, "init_db", no_db)
    with pytest.raises(RuntimeError):
        runtime.run(runtime.ensure_database)


# ---- Cognito custom challenge --------------------------------------------------


def define_event(*steps, user_not_found=False):
    session = [{"challengeName": name, "challengeResult": ok} for name, ok in steps]
    return {"request": {"session": session, "userNotFound": user_not_found}, "response": {}}


@pytest.mark.parametrize("steps, expected", [
    ([("SRP_A", True)], {"challengeName": "PASSWORD_VERIFIER", "issueTokens": False, "failAuthentication": False}),
    ([("SRP_A", True), ("PASSWORD_VERIFIER", True)], {"challengeName": "CUSTOM_CHALLENGE", "issueTokens": False}),
    ([("SRP_A", True), ("PASSWORD_VERIFIER", False)], {"failAuthentication": True}),
    ([("SRP_A", True), ("PASSWORD_VERIFIER", True), ("CUSTOM_CHALLENGE", True)], {"issueTokens": True}),
    ([("SRP_A", True), ("PASSWORD_VERIFIER", True), ("CUSTOM_CHALLENGE", False)], {"challengeName": "CUSTOM_CHALLENGE"}),
    ([("SRP_A", True), ("PASSWORD_VERIFIER", True)] + [("CUSTOM_CHALLENGE", False)] * 3, {"failAuthentication": True}),
    ([("CUSTOM_CHALLENGE", True)], {"failAuthentication": True, "issueTokens": False}),
    ([], {"failAuthentication": True}),
])
def test_define_auth_challenge_requires_password_then_biometric(steps, expected):
    response = auth_challenge.define_handler(define_event(*steps), None)["response"]
    for key, value in expected.items():
        assert response[key] == value


def test_unknown_users_fail():
    assert auth_challenge.define(define_event(("SRP_A", True), user_not_found=True))["response"]["failAuthentication"]


RP_ID = "niriksha.internal"
ORIGIN = "https://niriksha.internal"


class SoftwareAuthenticator:
    """A platform authenticator in software: P-256 key, user present and verified."""

    def __init__(self):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = os.urandom(16)
        numbers = self.key.public_key().public_numbers()
        self.cose = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: numbers.x.to_bytes(32, "big"), -3: numbers.y.to_bytes(32, "big")})

    def assert_(self, challenge_b64: str, origin: str = ORIGIN, sign_count: int = 5, flags: int = 0x05) -> str:
        client_data = json.dumps({"type": "webauthn.get", "challenge": challenge_b64, "origin": origin,
                                  "crossOrigin": False}).encode()
        auth_data = hashlib.sha256(RP_ID.encode()).digest() + bytes([flags]) + struct.pack(">I", sign_count)
        signature = self.key.sign(auth_data + hashlib.sha256(client_data).digest(), ec.ECDSA(hashes.SHA256()))
        cid = bytes_to_base64url(self.credential_id)
        return json.dumps({"id": cid, "rawId": cid, "type": "public-key", "response": {
            "clientDataJSON": bytes_to_base64url(client_data), "authenticatorData": bytes_to_base64url(auth_data),
            "signature": bytes_to_base64url(signature), "userHandle": None}, "clientExtensionResults": {}})


class MemoryCredentials:
    def __init__(self, sub, authenticator):
        self.sub = sub
        self.credentials = [StoredCredential(authenticator.credential_id, authenticator.cose, 1, ["internal", "bogus"])]
        self.used = []

    async def for_user(self, cognito_sub):
        return self.credentials if cognito_sub == self.sub else []

    async def record_use(self, credential_id, sign_count):
        self.used.append((credential_id, sign_count))


def challenge_flow(authenticator, store, answer_for=None, sub="user-sub"):
    created = asyncio.run(auth_challenge.create(
        {"request": {"userAttributes": {"sub": sub}, "challengeName": "CUSTOM_CHALLENGE"}, "response": {}}, store, RP_ID))
    response = created["response"]
    options = json.loads(response["publicChallengeParameters"]["options"])
    challenge = response["privateChallengeParameters"]["challenge"]
    answer = (answer_for or (lambda c: authenticator.assert_(c)))(challenge)
    verify_event = {"request": {"userAttributes": {"sub": sub}, "privateChallengeParameters": {"challenge": challenge},
                                "challengeAnswer": answer}, "response": {}}
    result = asyncio.run(auth_challenge.verify(verify_event, store, RP_ID, [ORIGIN]))
    return options, response, result["response"]["answerCorrect"]


def test_webauthn_challenge_accepts_the_registered_authenticator():
    device = SoftwareAuthenticator()
    store = MemoryCredentials("user-sub", device)
    options, response, correct = challenge_flow(device, store)
    assert correct and store.used == [(device.credential_id, 5)]
    assert options["rpId"] == RP_ID and options["userVerification"] == "required"
    assert options["allowCredentials"][0]["id"] == bytes_to_base64url(device.credential_id)
    assert response["challengeMetadata"] == "WEBAUTHN" and response["publicChallengeParameters"]["registered"] == "true"


@pytest.mark.parametrize("attack", ["other device", "wrong origin", "replayed counter", "no user verification", "garbage", "other user"])
def test_webauthn_challenge_refuses_bad_assertions(attack):
    device = SoftwareAuthenticator()
    store = MemoryCredentials("user-sub", device)
    impostor = SoftwareAuthenticator()
    impostor.credential_id = device.credential_id
    answers = {
        "other device": lambda c: impostor.assert_(c),
        "wrong origin": lambda c: device.assert_(c, origin="https://evil.example"),
        "replayed counter": lambda c: device.assert_(c, sign_count=1),
        "no user verification": lambda c: device.assert_(c, flags=0x01),
        "garbage": lambda c: "{",
        "other user": lambda c: device.assert_(c),
    }
    sub = "someone-else" if attack == "other user" else "user-sub"
    _, _, correct = challenge_flow(device, store, answers[attack], sub=sub)
    assert correct is False and store.used == []


def test_auth_handlers_read_the_relying_party_from_the_environment(monkeypatch):
    monkeypatch.setenv("WEBAUTHN_RP_ID", RP_ID)
    monkeypatch.setenv("WEBAUTHN_ORIGIN", f"{ORIGIN}, https://other.internal")
    assert auth_challenge._relying_party() == {"rp_id": RP_ID, "origins": [ORIGIN, "https://other.internal"]}
