"""What the model provider and the rule engine share: the prompt, the tool round limit and the chat log."""
import datetime
import logging
from pathlib import Path

from app.core.config import settings

logger = logging.getLogger("ai")

_PROMPT_PATH = Path(__file__).resolve().parent.parent / "prompts" / "system_prompt.md"
MAX_TOOL_ROUNDS = 5


class ModelUnavailable(Exception):
    """Bedrock is not set up, or did not answer."""


def load_system_prompt() -> str:
    try:
        return _PROMPT_PATH.read_text(encoding="utf-8").strip()
    except OSError as e:
        logger.warning(f"Could not read the system prompt file: {e}")
        return "You are the NIRIKSHA assistant. Answer only from tool results."


def save_chat_to_markdown(user_message: str, ai_reply: str, source: str):
    """Keeps a dated log of what was asked and answered."""
    if not settings.SAVE_AI_MARKDOWN:
        return
    try:
        now = datetime.datetime.now()
        settings.AI_MARKDOWN_DIR.mkdir(parents=True, exist_ok=True)
        with open(settings.AI_MARKDOWN_DIR / f"ai_dialog_{now:%Y-%m-%d}.md", "a", encoding="utf-8") as f:
            f.write(f"\n## [{now:%Y-%m-%d %H:%M:%S}] {source}\n\n")
            f.write(f"**Operator:** {user_message}\n\n**Assistant:**\n\n{ai_reply}\n\n---\n")
    except OSError as e:
        logger.warning(f"Failed to log the conversation: {e}")
