---
name: ai-telemetry-assistant
description: >-
  The NIRIKSHA assistant: tool-calling chat over an Amazon Bedrock model, confirm-before-change
  actions, rule-based fallback, and the docked AssistantPanel. Use when changing anything under
  backend/app/ai/, the /api/ai routes or frontend/src/components/assistant/.
---

# Assistant

Already built. Extend it, do not add a second chat UI or a second AI client.

| Part | File |
| :--- | :--- |
| Tool-call loop (`chat_with_bedrock`, at most 5 rounds) | `backend/app/ai/bedrock.py` |
| Placeholders sent to the model in place of names | `backend/app/ai/redaction.py` |
| Round limit, system prompt loader, chat log | `backend/app/ai/common.py` |
| Tools the model may call (`TOOL_DEFINITIONS`, `AssistantToolbox`) | `backend/app/ai/tools.py` |
| Answers when the model is unavailable | `backend/app/ai/diagnostics.py` |
| Routes: `POST /api/ai/chat` (streamed), `GET /api/ai/status` | `backend/app/routers/ai_assistant.py` |
| System prompt | `backend/app/prompts/system_prompt.md` |
| Docked panel and stream client | `frontend/src/components/assistant/` |

Rules:
- A new capability is a new tool: add its definition and a `_tool_<name>` method.
- Tools never expose passwords and never change anything. Changes are proposed (`_propose`) and applied only after the operator presses Confirm.
- Model settings come from `BEDROCK_MODEL_ID`, `BEDROCK_GUARDRAIL_ID` and `BEDROCK_GUARDRAIL_VERSION` in `.env`. A guardrail is mandatory.
- Calls are billed, so nothing polls the model: `/api/ai/status` only reports whether it is set up.
- Tests use a fake model (`backend/tests/support/bedrock.py`); never call the real service.
