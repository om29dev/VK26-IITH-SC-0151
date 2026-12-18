"""The assistant: what it can read, what it may only propose, and the model loop."""
import asyncio
import json
import time

import pytest
from botocore.exceptions import ClientError
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import db as repo
from app.ai import bedrock, common
from app.ai.diagnostics import build_offline_ai_response
from app.ai.redaction import PlaceholderVault
from app.ai.schemas import ChatMessage
from app.ai.tools import TOOL_DEFINITIONS, AssistantToolbox
from app.aws.settings import AwsSettings
from app.core.config import settings
from app.routers import ai_assistant
from tests.support.bedrock import call, say
from tests.support.layouts import site


class Forecast:
    def model_dump(self, by_alias=True):
        return {"status": "WARMING_UP"}


class Forecaster:
    def get_pole_forecast(self, _uid):
        return Forecast()

    def limit_for(self, uid):
        return self.get_site_thresholds().get(uid)

    def get_site_thresholds(self):
        return {1: 12.0}


def toolbox(registry=None):
    return AssistantToolbox(registry or site(), Forecaster(), lambda: {"database_connected": True})


async def seed():
    now = time.time()
    await repo.buffer_insert_telemetry({"pole_id": 1, "timestamp": now - 5, "source": "SERIAL:x",
                                        "water_depth": 7.0, "voltage": 0.0, "is_upright": True})
    await repo.buffer_insert_telemetry({"pole_id": 2, "timestamp": now, "source": "MQTT:poles", "water_depth": 99.0})
    await repo.flush_buffer_now()
    return await repo.record_alert_if_new(1, "flood_level", "warning", "Water high", "d", 20, "cm", "serial")


def test_reads_come_from_the_active_stream_only(db):
    async def body():
        alert = await seed()
        box, actions = toolbox(), []
        def run(name, args=None):
            return box.run(name, args, actions)

        results = {
            "live": await run("get_live_readings"),
            "one": await run("get_live_readings", {"node": 2}),
            "none": await run("get_live_readings", {"node": 3}),
            "history": await run("get_history", {"node": 2, "minutes": 5}),
            "stats": await run("get_statistics", {"node": 2, "minutes": 5}),
            "all_stats": await run("get_statistics"),
            "alerts": await run("get_alerts", {"node": 2, "status": "ALL"}),
            "forecast": await run("get_forecast", {"node": 2}),
            "limits": await run("get_water_limits"),
            "layout": await run("get_site_layout"),
            "health": await run("get_system_health"),
        }
        assert actions == []
        return alert, results

    alert, r = db(body)
    assert [x["node"] for x in r["live"]] == [2], "rows from another stream stay out"
    assert r["one"]["readings"]["water_depth"] == "7.0 cm" and "tilt_angle" not in r["one"]["readings"]
    assert r["none"] == {"error": "No data from that node."}
    assert r["history"][0]["water_depth"] == 7.0
    assert r["stats"]["sample_count"] == 1 and list(r["all_stats"]["nodes"]) == [2]
    assert r["alerts"][0]["id"] == alert["id"] and r["alerts"][0]["node"] == 2
    assert r["forecast"] == {"status": "WARMING_UP"}
    assert r["limits"] == {1: None, 2: 12.0, 3: None}
    assert len(r["layout"]["nodes"]) == 3 and r["health"]["database_connected"]


def test_proposals_change_nothing_until_confirmed(db):
    async def body():
        alert = await seed()
        box, actions = toolbox(), []
        await box.run("propose_assign_alert", {"alert_id": alert["id"], "assigned_to": "Crew"}, actions)
        await box.run("propose_resolve_alert", {"alert_id": str(alert["id"])}, actions)
        await box.run("propose_water_limit", {"node": 2, "limit_cm": 18}, actions)
        return alert, actions, await repo.get_alerts()

    alert, actions, alerts = db(body)
    assert [a["path"] for a in actions] == [
        f"/api/alerts/{alert['id']}/assign", f"/api/alerts/{alert['id']}/resolve", "/api/forecast/thresholds",
    ]
    assert actions[2]["body"] == {"pole_id": 1, "warning_threshold_cm": 18.0}
    assert len({a["id"] for a in actions}) == 3
    assert alerts[0]["status"] == "UNRESOLVED"


@pytest.mark.parametrize("name, args", [
    ("delete_everything", {}),
    ("get_history", {"node": 99}),
    ("get_history", {}),
    ("propose_resolve_alert", {"alert_id": 404}),
    ("propose_water_limit", {"node": 2, "limit_cm": -1}),
])
def test_model_mistakes_come_back_as_errors(name, args):
    actions = []
    assert "error" in asyncio.run(toolbox().run(name, args, actions))
    assert actions == []


def test_a_blank_assignee_is_refused(db):
    async def body():
        alert = await seed()
        return await toolbox().run("propose_assign_alert", {"alert_id": alert["id"], "assigned_to": " "}, [])

    assert "assigned to" in db(body)["error"]


def test_every_declared_tool_exists():
    for tool in TOOL_DEFINITIONS:
        assert hasattr(AssistantToolbox, f"_tool_{tool['function']['name']}")


CONFIG = AwsSettings(bedrock_model_id="test.model-v1:0", bedrock_guardrail_id="gr-test", bedrock_guardrail_version="1")


class Script:
    """A model that gives these replies in order, repeating the last; an exception is raised."""

    def __init__(self, *replies):
        self.replies, self.requests = list(replies), []

    def converse(self, **request):
        self.requests.append({**request, "messages": list(request["messages"])})
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        if isinstance(reply, Exception):
            raise reply
        return reply


THROTTLED = ClientError({"Error": {"Code": "ThrottlingException", "Message": "slow down"}}, "Converse")


def chat(model, prompt="hi", history=(), focus="", box=None, config=CONFIG):
    async def body():
        box_ = box or toolbox()
        stream = bedrock.chat_with_bedrock(prompt, list(history), focus, box_, client=model, config=config,
                                           vault=PlaceholderVault(box_.registry))
        return [event async for event in stream]

    return body


def test_the_model_can_call_tools_then_answer():
    model = Script(call("get_site_layout"), say("Three nodes \u2014 all fine."))

    events = asyncio.run(chat(model)())
    assert [e["type"] for e in events] == ["tool", "token"]
    assert events[1]["text"] == "Three nodes, all fine."
    assert "toolResult" in model.requests[1]["messages"][-1]["content"][0]


def test_the_tool_rounds_are_limited():
    model = Script(call("get_system_health"))

    events = asyncio.run(chat(model)())
    assert len(model.requests) == common.MAX_TOOL_ROUNDS
    assert "too many steps" in events[-1]["text"]


def test_a_proposal_reaches_the_caller_as_an_action(db):
    async def body():
        await seed()
        model = Script(call("propose_water_limit", {"node": "NODE_2", "limit_cm": 9}), say("Ready."))
        return await chat(model)()

    assert [e["type"] for e in db(body)] == ["tool", "action", "token"]


def test_an_absent_model_is_reported_before_anything_is_written():
    with pytest.raises(common.ModelUnavailable):
        asyncio.run(chat(Script(THROTTLED))())
    with pytest.raises(common.ModelUnavailable):
        asyncio.run(chat(Script(say("x")), config=AwsSettings(bedrock_model_id="", bedrock_guardrail_id=""))())


def test_a_reply_cut_off_midway_says_so():
    events = asyncio.run(chat(Script(call("get_site_layout"), THROTTLED))())
    assert "stopped before finishing" in events[-1]["text"]


def test_prompt_carries_focus_and_recent_history(monkeypatch, tmp_path):
    history = [ChatMessage(role="user" if i % 2 == 0 else "assistant", content=str(i)) for i in range(12)]
    model = Script(say("ok"))
    asyncio.run(chat(model, "now?", history, "the alerts page")())
    sent = model.requests[0]
    assert [m["content"][0]["text"] for m in sent["messages"]][::8] == ["4", "now?"]
    assert "currently looking at: the alerts page" in sent["system"][0]["text"]
    assert sent["guardrailConfig"]["guardrailIdentifier"] == "gr-test"
    monkeypatch.setattr(common, "_PROMPT_PATH", tmp_path / "gone.md")
    assert "tool results" in common.load_system_prompt()


def test_conversations_are_logged_when_enabled(monkeypatch, tmp_path):
    common.save_chat_to_markdown("q", "a", "Rule engine")
    assert not list(tmp_path.glob("ai_*"))
    monkeypatch.setattr(settings, "SAVE_AI_MARKDOWN", True)
    monkeypatch.setattr(settings, "AI_MARKDOWN_DIR", tmp_path)
    common.save_chat_to_markdown("why?", "because", "Rule engine")
    assert "why?" in next(tmp_path.glob("ai_dialog_*.md")).read_text(encoding="utf-8")
    monkeypatch.setattr(settings, "AI_MARKDOWN_DIR", next(tmp_path.glob("ai_dialog_*.md")))
    common.save_chat_to_markdown("q", "a", "Rule engine")


ALERT = {"node": 2, "title": "Water high", "status": "UNRESOLVED"}


def answer(query, latest=None, alerts=(), focus=None):
    return build_offline_ai_response(query, latest or {}, list(alerts), site(), focus)


def test_rule_engine_answers_for_any_number_of_nodes():
    live = {
        1: {"voltage": 9.0, "water_depth": 3.0, "is_upright": False},
        2: {"is_upright": False, "is_ml_anomaly": True},
    }
    assert "Critical" in answer("is there voltage?", live)
    assert "Node 2: 3.0 cm" in answer("water depth", live)
    assert "tilted" in answer("any tilt?", live).lower()
    assert "Open alerts: 1" in answer("show alerts", live, [ALERT])
    summary = answer("status", live)
    assert "hazards active" in summary and "tilt on node 2, 3" in summary and "Unusual" in summary
    assert "No data from node 1." in summary
    assert "Condition: normal" in answer("status", {1: {"voltage": 0.0}})
    assert "no data" in answer("status")
    focused = answer("how is this node", live, focus=2)
    assert "1 of 1 nodes" in focused


def assistant_client(registry=None):
    app = FastAPI()
    app.include_router(ai_assistant.create_ai_assistant_router(toolbox(registry)))
    return TestClient(app)


def events(response):
    return [json.loads(line) for line in response.text.splitlines()]


def test_chat_streams_from_the_model(monkeypatch):
    async def fake(message, _history, focus, _box):
        assert message == "hi" and focus == "the alerts page, node 2"
        yield {"type": "token", "text": "Hi"}

    monkeypatch.setattr(ai_assistant, "chat_with_bedrock", fake)
    monkeypatch.setattr(ai_assistant, "bedrock_engine_name", lambda: "Bedrock (test)")
    result = events(assistant_client().post("/api/ai/chat", json={"message": "hi", "page": "alerts", "active_pole": 1}))
    assert result == [{"type": "token", "text": "Hi"}, {"type": "done", "engine": "Bedrock (test)"}]


def test_chat_falls_back_to_rules_and_reports_failures(monkeypatch):
    monkeypatch.setattr(ai_assistant, "chat_with_bedrock", lambda *_args: bedrock.chat_with_bedrock(
        *_args, config=AwsSettings(bedrock_model_id="", bedrock_guardrail_id="")))
    result = events(assistant_client().post("/api/ai/chat", json={"message": "status"}))
    assert result[-1] == {"type": "done", "engine": "Rule engine"}

    async def broken(*_args):
        raise RuntimeError("boom")
        yield

    monkeypatch.setattr(ai_assistant, "chat_with_bedrock", broken)
    result = events(assistant_client().post("/api/ai/chat", json={"message": "status"}))
    assert result == [{"type": "error", "message": "The assistant could not finish that request."}]


@pytest.mark.parametrize("configured", [True, False])
def test_model_status(monkeypatch, configured):
    monkeypatch.setattr(ai_assistant, "is_configured", lambda: configured)
    assert assistant_client().get("/api/ai/status").json()["online"] is configured


def test_forecast_evaluation_comes_with_its_meaning(monkeypatch, tmp_path):
    from app.forecasting import warning_skill

    report = tmp_path / "audit.json"
    monkeypatch.setattr(warning_skill, "AUDIT_REPORT_PATH", report)
    missing = asyncio.run(toolbox().run("get_forecast_evaluation", {}, []))
    assert "error" in missing and "false_warnings" in missing["definitions"]

    events = {"crossings_scored": 10, "warned_in_advance": 4, "warning_episodes": 8, "false_warning_episodes": 2,
              "false_warning_ratio": 0.25, "detection_rate": 0.4, "lead_time_minutes": {"median": 7}}
    report.write_text(json.dumps({"events": {"chrono_test": {"10cm": {
        "v2_rolling": events, "v1_as_deployed": {"detection_rate": 0.3}}}}}), encoding="utf-8")
    found = asyncio.run(toolbox().run("get_forecast_evaluation", {"threshold_cm": 10}, []))
    assert found["false_warning_episodes"] == 2 and found["median_lead_time_minutes"] == 7
    assert "median_lead_time_minutes" in found["definitions"]
