"""
The assistant model, over the Bedrock Converse API. It runs inside the api service,
calls the AssistantToolbox tools, and sends the model nothing but placeholders (see redaction.py). A guardrail is mandatory.
"""
import asyncio
import copy
import logging
from typing import Any, AsyncIterator, Dict, List, Optional

from botocore.exceptions import BotoCoreError, ClientError

from app.ai.common import MAX_TOOL_ROUNDS, ModelUnavailable, load_system_prompt
from app.ai.redaction import PlaceholderVault
from app.ai.schemas import ChatMessage
from app.ai.tools import TOOL_DEFINITIONS, AssistantToolbox
from app.aws.clients import aws_client
from app.aws.settings import AwsSettings, aws_settings
from app.core.text import plain_text
from app.db.connection import get_pool

logger = logging.getLogger("ai.bedrock")

PLACEHOLDER_RULES = (
    "\nNodes, networks, people, places and phone numbers appear only as placeholders such as NODE_1, NETWORK_1 "
    "or PERSON_1. Use them exactly as written, in answers and in tool arguments. Never invent a real name. "
    "Times are relative to now, for example -4 min."
)


def is_configured(config: AwsSettings = aws_settings) -> bool:
    return bool(config.bedrock_model_id and config.bedrock_guardrail_id)


def bedrock_engine_name(config: AwsSettings = aws_settings) -> str:
    return f"Bedrock ({config.bedrock_model_id or 'not configured'})"


def tool_config() -> Dict[str, Any]:
    """The tool list in Converse form; a node is named by its placeholder, not its number."""
    tools = []
    for definition in TOOL_DEFINITIONS:
        function = copy.deepcopy(definition["function"])
        properties = function["parameters"].get("properties", {})
        if "node" in properties:
            properties["node"] = {"type": "string", "description": "Node placeholder, for example NODE_1"}
        if "assigned_to" in properties:
            properties["assigned_to"] = {"type": "string", "description": "Person placeholder, for example PERSON_1, or a team"}
        tools.append({"toolSpec": {"name": function["name"], "description": function["description"],
                                   "inputSchema": {"json": function["parameters"]}}})
    return {"tools": tools}


async def build_vault(toolbox: AssistantToolbox) -> PlaceholderVault:
    """Seeds the vault with every person and address the database knows, so free text is caught too."""
    people: List[str] = []
    addresses: List[str] = []
    pool = get_pool()
    if pool is not None:
        try:
            async with pool.acquire() as conn:
                rows = await conn.fetch("""
                    SELECT assigned_to AS v FROM alerts WHERE assigned_to IS NOT NULL
                    UNION SELECT resolved_by FROM alerts WHERE resolved_by IS NOT NULL
                    UNION SELECT display_name FROM app_user
                    UNION SELECT email FROM app_user WHERE email IS NOT NULL
                    UNION SELECT label FROM call_contact
                """)
                people = [r["v"] for r in rows if r["v"]]
                addresses = [r["address"] for r in await conn.fetch("SELECT address FROM node_addresses")]
        except Exception as exc:
            # Missing names only weaken the text pass; the guardrail still runs
            logger.warning(f"Could not load names for redaction: {type(exc).__name__}")
    return PlaceholderVault(toolbox.registry, people=people, addresses=addresses)


def _conversation(vault: PlaceholderVault, prompt: str, history: List[ChatMessage]) -> List[Dict[str, Any]]:
    """Converse wants user and assistant turns alternating, starting with the user."""
    turns: List[Dict[str, Any]] = []
    for item in [*history[-8:], ChatMessage(role="user", content=prompt)]:
        if item.role not in ("user", "assistant") or not item.content.strip():
            continue
        text = vault.redact_text(item.content)
        if turns and turns[-1]["role"] == item.role:
            turns[-1]["content"][0]["text"] += "\n\n" + text
        elif turns or item.role == "user":
            turns.append({"role": item.role, "content": [{"text": text}]})
    return turns


async def chat_with_bedrock(prompt: str, history: List[ChatMessage], focus: str, toolbox: AssistantToolbox,
                            client=None, config: AwsSettings = aws_settings,
                            vault: Optional[PlaceholderVault] = None) -> AsyncIterator[Dict[str, Any]]:
    """
    Yields `token`, `tool` and `action` events. Raises ModelUnavailable only before
    anything has been yielded, so the caller can still fall back.
    """
    if not is_configured(config):
        raise ModelUnavailable("Bedrock needs BEDROCK_MODEL_ID and BEDROCK_GUARDRAIL_ID.")
    client = client or aws_client("bedrock-runtime")
    vault = vault or await build_vault(toolbox)

    system = load_system_prompt() + PLACEHOLDER_RULES
    if focus:
        system += f"\n\nThe operator is currently looking at: {vault.redact_text(focus)}."
    messages = _conversation(vault, prompt, history)
    tools = tool_config()
    actions: List[Dict[str, Any]] = []
    produced = False

    try:
        for _ in range(MAX_TOOL_ROUNDS):
            response = await asyncio.to_thread(
                client.converse,
                modelId=config.bedrock_model_id,
                messages=messages,
                system=[{"text": system}],
                toolConfig=tools,
                inferenceConfig={"maxTokens": 1024, "temperature": 0.2},
                guardrailConfig={"guardrailIdentifier": config.bedrock_guardrail_id,
                                 "guardrailVersion": config.bedrock_guardrail_version, "trace": "disabled"},
            )
            message = response["output"]["message"]
            stop = response.get("stopReason")
            for block in message.get("content", []):
                if block.get("text"):
                    produced = True
                    yield {"type": "token", "text": plain_text(vault.restore_text(block["text"]))}
            if stop != "tool_use":
                if stop == "guardrail_intervened":
                    logger.info("Bedrock guardrail intervened on an assistant request.")
                return

            messages.append(message)
            results = []
            for block in message.get("content", []):
                use = block.get("toolUse")
                if not use:
                    continue
                produced = True
                yield {"type": "tool", "name": use["name"]}
                before = len(actions)
                result = await toolbox.run(use["name"], vault.restore_args(use.get("input") or {}), actions)
                for action in actions[before:]:
                    yield {"type": "action", "action": action}
                redacted = vault.redact_value(result, tool=use["name"])
                results.append({"toolResult": {"toolUseId": use["toolUseId"],
                                               "content": [{"json": redacted if isinstance(redacted, dict) else {"result": redacted}}]}})
            messages.append({"role": "user", "content": results})
        yield {"type": "token", "text": "\n\nThe model used too many steps and stopped before answering."}
    except (ClientError, BotoCoreError) as exc:
        if not produced:
            raise ModelUnavailable(f"Bedrock: {type(exc).__name__}") from exc
        logger.warning(f"Bedrock stopped mid answer: {type(exc).__name__}")
        yield {"type": "token", "text": "\n\nThe model stopped before finishing this answer."}
