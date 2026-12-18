"""Stands in for the Bedrock runtime, so the assistant can be exercised without AWS."""
import re


def _reply(content, stop="end_turn"):
    return {"output": {"message": {"role": "assistant", "content": content}}, "stopReason": stop}


def say(text):
    return _reply([{"text": text}])


def call(name, args=None):
    return _reply([{"toolUse": {"toolUseId": f"use-{name}", "name": name, "input": args or {}}}], "tool_use")


class FakeBedrock:
    """Proposes what the operator asks for, and reads the alerts for anything else."""

    def converse(self, **request):
        last = request["messages"][-1]["content"]
        if "toolResult" in last[0]:
            result = last[0]["toolResult"]["content"][0]["json"]
            if result.get("error"):
                return say(result["error"])
            if result.get("proposed"):
                return say("I have prepared that. Press Confirm to apply it.")
            return say("I checked the site.")
        prompt = last[0]["text"]
        assign = re.search(r"assign alert (\d+) to (.+)", prompt, re.I)
        if assign:
            return call("propose_assign_alert", {"alert_id": int(assign[1]), "assigned_to": assign[2].strip()})
        resolve = re.search(r"resolve alert (\d+)", prompt, re.I)
        if resolve:
            return call("propose_resolve_alert", {"alert_id": int(resolve[1])})
        return call("get_alerts")
