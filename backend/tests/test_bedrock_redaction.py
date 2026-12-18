"""
The Bedrock assistant may reach every tool but must learn nothing about the site.
Every request sent to the (stubbed) Bedrock client is captured and searched for
real names, places, coordinates, people and phone numbers.
"""
import asyncio
import json
import time

import boto3
import pytest
from botocore.stub import Stubber

from app.ai import bedrock
from app.ai.bedrock import chat_with_bedrock, tool_config
from app.ai.common import ModelUnavailable
from app.ai.redaction import PlaceholderVault
from app.ai.schemas import ChatMessage
from app.ai.tools import AssistantToolbox
from app.aws.settings import AwsSettings
from app.db import connection
from app.nodes import node_registry
from app.nodes.registry import Network, Node

CONFIG = AwsSettings(bedrock_model_id="anthropic.claude-test-v1:0", bedrock_guardrail_id="gr-niriksha", bedrock_guardrail_version="3")

SECRETS = [
    "Market Road", "Tilak Chowk", "Pune East Mesh", "FC Road", "Shivaji Nagar", "Pune",
    "18.52043", "73.85674", "Ramesh Kulkarni", "Ramesh", "Priya Deshmukh", "priya@corp.example",
    "9822012345", "98220 12345", "98220", "a4cf12aa01", "COM7", "mqtt.site.internal",
]


def site():
    node_registry.load(
        [Node(uid=140, number=14, name="Market Road", network=1, role="relay", lat=18.52043, lng=73.85674,
              sensors=["voltage", "water_depth"], hardware_id="a4cf12aa01"),
         Node(uid=150, number=15, name="Tilak Chowk Gateway", network=1, role="gateway", lat=18.51, lng=73.85,
              sensors=["voltage"])],
        [Network(number=1, name="Pune East Mesh", serial_port="COM7")])


class Forecaster:
    def limit_for(self, uid):
        return 30.0


def health():
    return {"stream": "serial", "serial": {"port": "COM7", "connected": True, "last_error": "COM7 busy"},
            "mqtt": {"connected": False, "broker": "mqtt.site.internal", "topic": "niriksha/serial/1/telemetry"},
            "network_gateways": [{"network": 1, "port": "COM7", "is_connected": True, "last_error": None}]}


def converse_response(content, stop):
    return {"output": {"message": {"role": "assistant", "content": content}}, "stopReason": stop,
            "usage": {"inputTokens": 10, "outputTokens": 10, "totalTokens": 20}, "metrics": {"latencyMs": 5}}


def tool_use(use_id, name, args):
    return {"toolUse": {"toolUseId": use_id, "name": name, "input": args}}


@pytest.fixture
def bedrock_client():
    client = boto3.client("bedrock-runtime", region_name="ap-south-1", aws_access_key_id="x", aws_secret_access_key="x")
    captured = []
    client.meta.events.register("before-parameter-build.bedrock-runtime.Converse",
                                lambda params, **kwargs: captured.append(json.loads(json.dumps(params, default=str))))
    client.captured = captured
    return client


async def _seed_database():
    async with connection.get_pool().acquire() as conn:
        await conn.execute("TRUNCATE app_user, call_contact RESTART IDENTITY CASCADE")
        await conn.execute("INSERT INTO app_user (cognito_sub, display_name, email, role) VALUES ('s1', 'Priya Deshmukh', 'priya@corp.example', 'admin')")
        await conn.execute("""INSERT INTO node_addresses (lat, lng, address, source)
                              VALUES (18.52043, 73.85674, 'FC Road, Shivaji Nagar, Pune', 'nominatim')""")
        await conn.execute("""
            INSERT INTO alerts (pole_id, alert_type, severity, title, description, trigger_value, unit, status, assigned_to, notes, source)
            VALUES (140, 'voltage_surge', 'critical', 'Voltage Hazard (7.8V | Index: 80%)', 'Voltage above 5 V near Market Road',
                    7.8, 'V', 'UNRESOLVED', 'Ramesh Kulkarni', 'Ramesh Kulkarni +91 98220 12345 is on site', 'serial')""")


def test_no_site_data_reaches_bedrock_in_a_realistic_conversation(db, bedrock_client, monkeypatch):
    site()
    now = time.time()

    async def recent(limit=100, stream=None, **kwargs):
        return [{"pole_id": 140, "timestamp": now - 240, "voltage": 7.8, "water_depth": 41.0, "is_upright": True,
                 "source": "SERIAL:COM7", "seq": 9, "anomaly_score": 0.4}]

    monkeypatch.setattr("app.ai.tools.get_recent_telemetry", recent)
    toolbox = AssistantToolbox(node_registry, Forecaster(), health)

    with Stubber(bedrock_client) as stub:
        stub.add_response("converse", converse_response(
            [{"text": "Checking NODE_1."}, tool_use("t1", "get_live_readings", {"node": "NODE_1"})], "tool_use"))
        stub.add_response("converse", converse_response(
            [tool_use("t2", "get_alerts", {}), tool_use("t3", "get_site_layout", {}),
             tool_use("t4", "get_system_health", {}), tool_use("t5", "get_water_limits", {})], "tool_use"))
        stub.add_response("converse", converse_response(
            [tool_use("t6", "propose_assign_alert", {"alert_id": 1, "assigned_to": "PERSON_1", "notes": "Check NODE_1"})],
            "tool_use"))
        stub.add_response("converse", converse_response(
            [{"text": "NODE_1 reads 7.8 V, above 5 V, with water at 41 cm. The alert is assigned to PERSON_1."}], "end_turn"))

        async def conversation():
            await _seed_database()
            history = [ChatMessage(role="assistant", content="Welcome."),
                       ChatMessage(role="user", content="Is pole 14 at Market Road ok? Priya Deshmukh asked."),
                       ChatMessage(role="assistant", content="Node 14 was normal an hour ago.")]
            prompt = ("Why is Market Road pole alarming? Ramesh Kulkarni said call him on +91 98220 12345. "
                      "It is at 18.52043, 73.85674 near Shivaji Nagar on network 1. Mail priya@corp.example.")
            events = []
            async for event in chat_with_bedrock(prompt, history, "the overview page, node 14", toolbox,
                                                 client=bedrock_client, config=CONFIG):
                events.append(event)
            return events

        events = db(conversation)
        stub.assert_no_pending_responses()

    requests = bedrock_client.captured
    assert len(requests) == 4
    for request in requests:
        sent = json.dumps(request)
        for secret in SECRETS:
            assert secret.lower() not in sent.lower(), f"{secret!r} reached Bedrock"
        assert request["guardrailConfig"] == {"guardrailIdentifier": "gr-niriksha", "guardrailVersion": "3", "trace": "disabled"}
        assert request["modelId"] == CONFIG.bedrock_model_id

    first = json.dumps(requests[0])
    assert "NODE_1" in first and "PERSON_" in first and "PHONE_1" in first and "[location removed]" in first
    readings = json.dumps(requests[1]["messages"][-1])
    assert "NODE_1" in readings and "-4 min" in readings and "7.8 V" in readings
    layout_and_alerts = json.dumps(requests[2]["messages"][-1])
    assert "NETWORK_1" in layout_and_alerts and "Voltage Hazard (7.8V" in layout_and_alerts

    answer = "".join(e.get("text", "") for e in events if e["type"] == "token")
    assert "node 14 (Market Road)" in answer
    assert "NODE_" not in answer and "PERSON_" not in answer
    assert [e["name"] for e in events if e["type"] == "tool"] == [
        "get_live_readings", "get_alerts", "get_site_layout", "get_system_health", "get_water_limits", "propose_assign_alert"]
    action = next(e["action"] for e in events if e["type"] == "action")
    assert action["path"] == "/api/alerts/1/assign"
    assert action["body"]["assigned_to"] in ("Ramesh Kulkarni", "Priya Deshmukh", "priya@corp.example")
    assert action["body"]["notes"] == "Check 14"


def test_bedrock_needs_a_model_and_a_guardrail():
    async def run():
        async for _ in chat_with_bedrock("hi", [], "", None, client=object(), config=AwsSettings(bedrock_model_id="m")):
            pass

    with pytest.raises(ModelUnavailable, match="GUARDRAIL"):
        asyncio.run(run())


def test_bedrock_errors_before_any_output_fall_back(bedrock_client, monkeypatch):
    site()
    vault = PlaceholderVault(node_registry)
    with Stubber(bedrock_client) as stub:
        stub.add_client_error("converse", "AccessDeniedException", "no access")

        async def run():
            async for _ in chat_with_bedrock("hi", [], "", AssistantToolbox(node_registry, Forecaster(), health),
                                             client=bedrock_client, config=CONFIG, vault=vault):
                pass

        with pytest.raises(ModelUnavailable):
            asyncio.run(run())


def test_guardrail_interventions_and_mid_answer_failures(bedrock_client):
    site()
    toolbox = AssistantToolbox(node_registry, Forecaster(), health)
    with Stubber(bedrock_client) as stub:
        stub.add_response("converse", converse_response([{"text": "Sorry, I cannot help with that."}], "guardrail_intervened"))
        stub.add_response("converse", converse_response(
            [{"text": "Looking."}, tool_use("t1", "get_water_limits", {})], "tool_use"))
        stub.add_client_error("converse", "ThrottlingException", "slow down")

        async def run():
            return [e async for e in chat_with_bedrock("x", [], "", toolbox, client=bedrock_client, config=CONFIG,
                                                       vault=PlaceholderVault(node_registry))]

        assert [e["text"] for e in asyncio.run(run())] == ["Sorry, I cannot help with that."]
        tail = asyncio.run(run())
        assert tail[-1]["text"].strip() == "The model stopped before finishing this answer."


def test_tool_specs_ask_for_placeholders():
    specs = {t["toolSpec"]["name"]: t["toolSpec"] for t in tool_config()["tools"]}
    assert specs["get_history"]["inputSchema"]["json"]["properties"]["node"]["type"] == "string"
    assert "PERSON_1" in specs["propose_assign_alert"]["inputSchema"]["json"]["properties"]["assigned_to"]["description"]


def test_vault_round_trips_and_handles_odd_values():
    site()
    vault = PlaceholderVault(node_registry, people=["Asha Rao", ""], addresses=["12, MG Road"])
    text = vault.redact_text("Asha Rao at MG Road checked gateway #15, node 99, mesh 4 and 8.123456")
    assert "Asha" not in text and "MG Road" not in text and "NODE_2" in text and "NODE_UNKNOWN" in text
    assert "NETWORK_" in text and "8.123456" not in text
    assert vault.restore_text(text).startswith("Asha Rao at 12, MG Road checked node 15 (Tilak Chowk Gateway)")
    assert vault.restore_args({"node": "NODE_2", "list": ["PERSON_1"], "n": 3}) == {"node": 15, "list": ["Asha Rao"], "n": 3}
    odd = vault.redact_value({"pole_id": None, "network": 1, "at": "soon", "time": None, "uid": "x"})
    assert odd == {"node": None, "network": "NETWORK_1", "at": "soon", "time": None, "uid": "x"}
    assert vault.person("PERSON_1") == "PERSON_1" and vault.person("  ") == ""
    assert "Asha Rao" in vault.known_values
    assert bedrock.bedrock_engine_name(CONFIG) == "Bedrock (anthropic.claude-test-v1:0)"
