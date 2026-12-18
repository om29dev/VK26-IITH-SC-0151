import json
import logging
from typing import Any, AsyncIterator, Dict, Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.ai.bedrock import bedrock_engine_name, chat_with_bedrock, is_configured
from app.ai.common import ModelUnavailable, save_chat_to_markdown
from app.ai.diagnostics import build_offline_ai_response
from app.ai.ollama import chat_with_ollama, is_ollama_configured, ollama_engine_name
from app.ai.schemas import ChatRequest
from app.ai.tools import AssistantToolbox
from app.aws.settings import aws_settings
from app.connection_manager import ws_manager
from app.core.config import settings
from app.core.runtime_settings import runtime_settings
from app.db.settings_repo import get_setting, set_setting

logger = logging.getLogger("routers.ai")

RULE_ENGINE = "Rule engine"
AI_PROVIDERS = ("bedrock", "ollama")


class AiSettingsUpdate(BaseModel):
    provider: str
    ollama_host: Optional[str] = None
    ollama_model: Optional[str] = None


def _normalize_ai_config(saved: Optional[Dict[str, Any]]) -> Dict[str, str]:
    saved = saved or {}
    provider = str(saved.get("provider") or settings.AI_PROVIDER or "bedrock").strip().lower()
    if provider not in AI_PROVIDERS:
        provider = "bedrock"
    ollama_host = str(saved.get("ollama_host") if saved.get("ollama_host") is not None else settings.OLLAMA_HOST).strip().rstrip("/")
    ollama_model = str(saved.get("ollama_model") if saved.get("ollama_model") is not None else settings.OLLAMA_MODEL).strip()
    return {
        "provider": provider,
        "ollama_host": ollama_host,
        "ollama_model": ollama_model,
    }


def _current_ai_config() -> Dict[str, str]:
    return _normalize_ai_config(runtime_settings.load("ai"))


async def _load_ai_config() -> Dict[str, str]:
    db_saved = await get_setting("ai")
    if db_saved:
        return _normalize_ai_config(db_saved)
    return _current_ai_config()


def create_ai_assistant_router(toolbox: AssistantToolbox):
    router = APIRouter(prefix="/api/ai", tags=["ai-assistant"])

    def focus_text(req: ChatRequest) -> str:
        parts = []
        if req.page:
            parts.append(f"the {req.page} page")
        node = toolbox.registry.get(req.active_pole) if req.active_pole else None
        if node:
            parts.append(f"node {node.number}")
        return ", ".join(parts)

    async def events(req: ChatRequest) -> AsyncIterator[Dict[str, Any]]:
        cfg = await _load_ai_config()
        provider = cfg["provider"]
        reply = ""
        engine = (
            ollama_engine_name(cfg["ollama_model"])
            if provider == "ollama"
            else bedrock_engine_name()
        )
        try:
            if provider == "ollama":
                stream = chat_with_ollama(
                    req.message,
                    req.history or [],
                    focus_text(req),
                    toolbox,
                    host=cfg["ollama_host"],
                    model=cfg["ollama_model"],
                )
            else:
                stream = chat_with_bedrock(req.message, req.history or [], focus_text(req), toolbox)
            async for event in stream:
                reply += event.get("text", "")
                yield event
        except ModelUnavailable as exc:
            logger.info(f"Model unavailable, answering from rules: {exc}")
            engine = RULE_ENGINE
            reply = build_offline_ai_response(
                req.message,
                await toolbox.latest_by_uid(),
                await toolbox.open_alerts(),
                toolbox.registry,
                req.active_pole,
            )
            yield {"type": "token", "text": reply}
        except Exception as exc:
            logger.error(f"Assistant failed: {exc}")
            yield {"type": "error", "message": "The assistant could not finish that request."}
            return
        save_chat_to_markdown(req.message, reply, engine)
        yield {"type": "done", "engine": engine}

    @router.post("/chat")
    async def chat(req: ChatRequest):
        """Newline delimited JSON events, so the answer appears as it is written."""
        async def body():
            async for event in events(req):
                yield json.dumps(event) + "\n"

        return StreamingResponse(body(), media_type="application/x-ndjson")

    @router.get("/status")
    async def status():
        # Whether it is set up, not a live call: every call to the model is billed
        cfg = await _load_ai_config()
        provider = cfg["provider"]
        bedrock_ok = is_configured()
        ollama_ok = is_ollama_configured(cfg["ollama_host"], cfg["ollama_model"])
        if provider == "ollama":
            model = cfg["ollama_model"]
            online = ollama_ok
        else:
            model = aws_settings.bedrock_model_id
            online = bedrock_ok
        return {
            "provider": provider,
            "model": model,
            "online": online,
            "bedrock_configured": bedrock_ok,
            "ollama_configured": ollama_ok,
            "ollama_host": cfg["ollama_host"],
            "ollama_model": cfg["ollama_model"],
        }

    @router.get("/settings")
    async def get_ai_settings():
        cfg = await _load_ai_config()
        return {
            **cfg,
            "available": list(AI_PROVIDERS),
            "bedrock_model": aws_settings.bedrock_model_id,
            "bedrock_configured": is_configured(),
            "ollama_configured": is_ollama_configured(cfg["ollama_host"], cfg["ollama_model"]),
        }

    @router.post("/settings")
    async def update_ai_settings(req: AiSettingsUpdate):
        provider = req.provider.strip().lower()
        if provider not in AI_PROVIDERS:
            raise HTTPException(status_code=400, detail=f"Unsupported AI provider: {req.provider}")
        current = await _load_ai_config()
        next_cfg = {
            "provider": provider,
            "ollama_host": (req.ollama_host if req.ollama_host is not None else current["ollama_host"]).strip().rstrip("/"),
            "ollama_model": (req.ollama_model if req.ollama_model is not None else current["ollama_model"]).strip(),
        }
        saved_local = runtime_settings.save("ai", next_cfg)
        saved_db = await set_setting("ai", next_cfg)
        if not saved_local and not saved_db:
            raise HTTPException(status_code=500, detail="Could not persist AI settings")
        payload = {
            **next_cfg,
            "available": list(AI_PROVIDERS),
            "bedrock_model": aws_settings.bedrock_model_id,
            "bedrock_configured": is_configured(),
            "ollama_configured": is_ollama_configured(next_cfg["ollama_host"], next_cfg["ollama_model"]),
        }
        await ws_manager.broadcast({"type": "AI_SETTINGS_CHANGED", **payload})
        return payload

    return router
