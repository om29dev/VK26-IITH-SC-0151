"""Phone calls for critical alerts: recipients, rounds, acknowledgement, escalation, idempotency, SQS and voice."""
import asyncio
import json

import boto3
import pytest
from botocore.stub import Stubber

from app.aws.envelope import set_cipher
from app.aws.settings import AwsSettings
from app.db import connection
from app.notify import queue
from app.notify import repo as notify_repo
from app.notify.dispatcher import CallDispatcher, hazard_phrase, render
from app.notify.notifier import LogNotifier, VoiceNotifier, get_notifier, set_notifier
from tests.support.access import ACCESS_TABLES, local_cipher

SETTINGS = AwsSettings(call_max_rounds=2, call_round_interval_sec=120)


class FakePhone:
    def __init__(self, failing=()):
        self.calls = []
        self.failing = set(failing)

    async def call(self, phone, text, context=None):
        if phone in self.failing:
            raise RuntimeError("busy")
        self.calls.append((phone, text, context))
        return f"msg-{len(self.calls)}"


@pytest.fixture
def cipher():
    sealed = local_cipher()
    set_cipher(sealed)
    yield sealed
    set_cipher(None)


async def _site(cipher, extra_contact_networks=(2,)):
    """Node 7 (uid 70) in network 1; three people and two contacts with different reach."""
    async with connection.get_pool().acquire() as conn:
        await conn.execute(f"TRUNCATE {ACCESS_TABLES} RESTART IDENTITY CASCADE")
        await conn.execute("INSERT INTO nodes (uid, number, name, network) VALUES (70, 7, 'Market Road', 1)")

        async def user(name, role, phone, verified=True, enabled=True, disabled=False):
            await conn.execute("""
                INSERT INTO app_user (cognito_sub, display_name, role, phone_cipher, phone_last4, phone_verified, call_enabled, disabled)
                VALUES ($1, $1, $2, $3, $4, $5, $6, $7)""", name, role, cipher.encrypt(phone), phone[-4:], verified, enabled, disabled)

        await user("operator-on", "operator", "+919000000001")
        await user("operator-off", "operator", "+919000000002", enabled=False)
        await user("unverified", "operator", "+919000000003", verified=False)
        await user("gone", "operator", "+919000000004", disabled=True)
        await user("admin", "admin", "+919000000005", enabled=False)

        async def contact(label, phone, networks, verified=True, enabled=True):
            await conn.execute("""
                INSERT INTO call_contact (label, phone_cipher, phone_last4, network_ids, verified, enabled)
                VALUES ($1, $2, $3, $4, $5, $6)""", label, cipher.encrypt(phone), phone[-4:], list(networks), verified, enabled)

        await contact("everywhere", "+919000000010", [])
        await contact("network 1", "+919000000011", [1, 3])
        await contact("other network", "+919000000012", list(extra_contact_networks))
        await contact("unverified", "+919000000013", [], verified=False)
        await contact("disabled", "+919000000014", [], enabled=False)

        return await conn.fetchval("""
            INSERT INTO alerts (pole_id, alert_type, severity, title, status, source)
            VALUES (70, 'voltage_surge', 'critical', 'Voltage Hazard', 'UNRESOLVED', 'serial') RETURNING id""")


async def _set_status(alert_id, status):
    async with connection.get_pool().acquire() as conn:
        await conn.execute("UPDATE alerts SET status = $2 WHERE id = $1", alert_id, status)


def test_rounds_call_the_right_people_until_escalation(db, cipher):
    phone = FakePhone(failing={"+919000000011"})

    async def body():
        alert_id = await _site(cipher)
        dispatcher = CallDispatcher(phone, SETTINGS)
        assert await dispatcher.step(alert_id, 1) == 120
        first = sorted(number for number, _, _ in phone.calls)
        assert first == ["+919000000001", "+919000000010"]
        assert phone.calls[0][1] == "NIRIKSHA critical alert. Node 7, voltage hazard. Open the dashboard to acknowledge."
        assert "Market Road" not in json.dumps(phone.calls)

        assert await dispatcher.step(alert_id, 1) == 120, "a redelivered message only reschedules"
        assert len(phone.calls) == 2
        assert await dispatcher.step(alert_id, 3) is None, "rounds run in order"

        assert await dispatcher.step(alert_id, 2) == 120
        assert await dispatcher.step(alert_id, 3) is None
        assert phone.calls[-1][0] == "+919000000005" and "escalation" in phone.calls[-1][1]
        assert (await notify_repo.dispatch_state(alert_id))["state"] == "ESCALATED"

        attempts = await notify_repo.attempts_for(alert_id)
        assert [(a["round"], a["status"]) for a in attempts].count((1, "FAILED")) == 1
        assert {a["status"] for a in attempts} == {"QUEUED", "FAILED"}
        assert len(attempts) == 3 + 3 + 1

    db(body)


def test_acknowledging_stops_the_calls(db, cipher):
    phone = FakePhone()

    async def body():
        alert_id = await _site(cipher)
        dispatcher = CallDispatcher(phone, SETTINGS)
        assert await dispatcher.step(alert_id, 1) == 120
        await _set_status(alert_id, "ASSIGNED")
        assert await dispatcher.step(alert_id, 2) is None
        assert (await notify_repo.dispatch_state(alert_id))["state"] == "ACKNOWLEDGED"
        assert len(phone.calls) == 3

    db(body)


def test_nobody_to_call_and_vanished_alerts_end_the_dispatch(db, cipher):
    async def body():
        alert_id = await _site(cipher)
        async with connection.get_pool().acquire() as conn:
            await conn.execute("UPDATE app_user SET call_enabled = FALSE")
            await conn.execute("UPDATE call_contact SET enabled = FALSE")
        assert await CallDispatcher(FakePhone(), SETTINGS).step(alert_id, 1) is None
        assert (await notify_repo.dispatch_state(alert_id))["state"] == "NO_RECIPIENTS"
        assert await CallDispatcher(FakePhone(), SETTINGS).step(9999, 1) is None
        assert (await notify_repo.dispatch_state(9999))["state"] == "ALERT_GONE"

    db(body)


def test_local_mode_runs_every_round_in_process(db, cipher, monkeypatch):
    phone = FakePhone()
    set_notifier(phone)
    sleeps = []

    async def no_wait(seconds):
        sleeps.append(seconds)

    monkeypatch.setattr("app.notify.dispatcher.asyncio.sleep", no_wait)

    async def body():
        alert_id = await _site(cipher)
        await queue.enqueue_critical_alert({"id": alert_id, "severity": "warning"}, SETTINGS)
        await queue.enqueue_critical_alert({"id": alert_id, "severity": "critical"}, SETTINGS)
        await asyncio.gather(*queue._local_tasks)
        assert sleeps == [120, 120]
        assert (await notify_repo.dispatch_state(alert_id))["state"] == "ESCALATED"
        await queue.cancel_local_dispatch()

    try:
        db(body)
    finally:
        set_notifier(None)


def test_sqs_messages_for_first_and_later_rounds():
    sqs = boto3.client("sqs", region_name="ap-south-1", aws_access_key_id="x", aws_secret_access_key="x")
    fifo = "https://sqs.ap-south-1.amazonaws.com/123456789012/critical-alerts.fifo"
    rounds = "https://sqs.ap-south-1.amazonaws.com/123456789012/call-rounds"
    config = AwsSettings(critical_alert_queue_url=fifo, call_rounds_queue_url=rounds)
    with Stubber(sqs) as stub:
        stub.add_response("send_message", {"MessageId": "m1"}, {
            "QueueUrl": fifo, "MessageBody": '{"alert_id": 5, "round": 1}',
            "MessageGroupId": "alert-5", "MessageDeduplicationId": "alert-5-1"})
        stub.add_response("send_message", {"MessageId": "m2"}, {
            "QueueUrl": rounds, "MessageBody": '{"alert_id": 5, "round": 2}', "DelaySeconds": 900})
        queue.send_first_round(5, config, sqs)
        queue.send_next_round(5, 2, 4000, config, sqs)
        stub.assert_no_pending_responses()
    with pytest.raises(RuntimeError, match="standard queue"):
        queue.send_next_round(5, 2, 60, AwsSettings(critical_alert_queue_url=fifo, call_rounds_queue_url=""), sqs)


def test_enqueue_uses_sqs_when_configured_and_never_raises(monkeypatch):
    sent = []
    monkeypatch.setattr(queue, "send_first_round", lambda alert_id, config: sent.append(alert_id))
    config = AwsSettings(critical_alert_queue_url="https://sqs/q.fifo")
    asyncio.run(queue.enqueue_critical_alert({"id": 8, "severity": "critical"}, config))
    assert sent == [8]

    def broken(alert_id, config):
        raise RuntimeError("queue down")

    monkeypatch.setattr(queue, "send_first_round", broken)
    asyncio.run(queue.enqueue_critical_alert({"id": 9, "severity": "critical"}, config))
    asyncio.run(queue.enqueue_critical_alert(None, config))


def test_voice_notifier_sends_one_voice_message():
    client = boto3.client("pinpoint-sms-voice-v2", region_name="ap-south-1", aws_access_key_id="x", aws_secret_access_key="x")
    config = AwsSettings(voice_origination_identity="pool-abc", voice_configuration_set="calls", voice_id="KAJAL")
    with Stubber(client) as stub:
        stub.add_response("send_voice_message", {"MessageId": "voice-1"}, {
            "DestinationPhoneNumber": "+919000000001", "OriginationIdentity": "pool-abc", "MessageBody": "Hello",
            "MessageBodyTextType": "TEXT", "VoiceId": "KAJAL", "ConfigurationSetName": "calls", "Context": {"alert_id": "1"}})
        assert asyncio.run(VoiceNotifier(config, client).call("+919000000001", "Hello", {"alert_id": "1"})) == "voice-1"
        stub.assert_no_pending_responses()


def test_local_notifier_and_message_wording():
    set_notifier(None)
    assert isinstance(get_notifier(), (LogNotifier, VoiceNotifier))
    set_notifier(None)
    assert hazard_phrase("landslide_tilt") == "tilt hazard" and hazard_phrase("flood_level") == "critical hazard"
    assert render("Node {node}: {hazard}", {"node_number": None, "pole_id": 4, "alert_type": "tilt_collapse"}) == "Node 4: tilt hazard"
    assert render("Broken {place}", {"node_number": 2, "alert_type": "voltage_surge"}).startswith("NIRIKSHA critical alert. Node 2")
