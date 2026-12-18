"""Optional local/remote Ollama chat client with tool-calling loop."""
import json
import logging
from typing import Any, AsyncIterator, Dict, List

import httpx

from app.ai.common import MAX_TOOL_ROUNDS, ModelUnavailable, load_system_prompt
from app.ai.schemas import ChatMessage
from app.ai.tools import TOOL_DEFINITIONS, AssistantToolbox
from app.core.config import settings
from app.core.text import plain_text

logger = logging.getLogger("ai.ollama")


def is_ollama_configured(host: str = "", model: str = "") -> bool:
    return bool((host or settings.OLLAMA_HOST).strip() and (model or settings.OLLAMA_MODEL).strip())


def ollama_engine_name(model: str = "") -> str:
    chosen = (model or settings.OLLAMA_MODEL).strip()
    return f"Ollama ({chosen or 'not configured'})"


def _build_messages(system: str, prompt: str, history: List[ChatMessage]) -> List[Dict[str, Any]]:
    messages: List[Dict[str, Any]] = [{"role": "system", "content": system}]
    for item in history[-8:]:
        if item.role in ("user", "assistant") and item.content.strip():
            messages.append({"role": item.role, "content": item.content})
    messages.append({"role": "user", "content": prompt})
    return messages


async def chat_with_ollama(
    prompt: str,
    history: List[ChatMessage],
    focus: str,
    toolbox: AssistantToolbox,
    host: str = "",
    model: str = "",
) -> AsyncIterator[Dict[str, Any]]:
    """Yields token, tool, and action events from Ollama /api/chat."""
    base_url = (host or settings.OLLAMA_HOST).strip().rstrip("/")
    model_name = (model or settings.OLLAMA_MODEL).strip()
    if not base_url or not model_name:
        raise ModelUnavailable("Ollama needs OLLAMA_HOST and OLLAMA_MODEL.")

    system = load_system_prompt()
    if focus:
        system += f"\n\nThe operator is currently looking at: {focus}."
    messages = _build_messages(system, prompt, history)
    actions: List[Dict[str, Any]] = []
    produced = False

    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            for _ in range(MAX_TOOL_ROUNDS):
                res = await client.post(
                    f"{base_url}/api/chat",
                    json={
                        "model": model_name,
                        "messages": messages,
                        "tools": TOOL_DEFINITIONS,
                        "stream": False,
                        "options": {"temperature": 0.2},
                    },
                )
                if res.status_code >= 400:
                    raise ModelUnavailable(f"Ollama returned HTTP {res.status_code}")
                data = res.json()
                message = data.get("message") or {}
                content = message.get("content") or ""
                if content:
                    produced = True
                    yield {"type": "token", "text": plain_text(content)}

                tool_calls = message.get("tool_calls") or []
                if not tool_calls:
                    return

                messages.append({"role": "assistant", "content": content, "tool_calls": tool_calls})
                for call in tool_calls:
                    fn = call.get("function") or {}
                    name = fn.get("name", "")
                    raw_args = fn.get("arguments") or {}
                    if isinstance(raw_args, str):
                        try:
                            raw_args = json.loads(raw_args)
                        except ValueError:
                            raw_args = {}
                    produced = True
                    yield {"type": "tool", "name": name}
                    before = len(actions)
                    result = await toolbox.run(name, raw_args, actions)
                    for action in actions[before:]:
                        yield {"type": "action", "action": action}
                    messages.append({"role": "tool", "content": json.dumps(result, default=str)})

            yield {"type": "token", "text": "\n\nThe model used too many steps and stopped before answering."}
    except (httpx.HTTPError, ValueError) as exc:
        if not produced:
            raise ModelUnavailable(f"Ollama: {type(exc).__name__}") from exc
        logger.warning(f"Ollama stopped mid answer: {type(exc).__name__}")
        yield {"type": "token", "text": "\n\nThe model stopped before finishing this answer."}
