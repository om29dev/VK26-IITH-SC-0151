import os
from dataclasses import dataclass, field
from typing import List

# Importing the core settings loads backend/.env before anything below reads it
import app.core.config  # noqa: F401


def _text(key: str, default: str = "") -> str:
    return os.getenv(key, default).strip()


def _int(key: str, default: int) -> int:
    try:
        return int(os.getenv(key, str(default)))
    except ValueError:
        return default


def _list(key: str, default: str = "") -> List[str]:
    return [item.strip() for item in os.getenv(key, default).split(",") if item.strip()]


@dataclass
class AwsSettings:
    """Read once at import; tests build their own instance instead of patching the environment."""

    region: str = field(default_factory=lambda: _text("AWS_REGION") or _text("AWS_DEFAULT_REGION"))

    # Auth: ALB signs x-amzn-oidc-data; groups come from the Cognito access token
    alb_arns: List[str] = field(default_factory=lambda: _list("ALB_ARN"))
    alb_key_url: str = field(default_factory=lambda: _text("ALB_PUBLIC_KEY_URL", "https://public-keys.auth.elb.{region}.amazonaws.com/{kid}"))
    cognito_user_pool_id: str = field(default_factory=lambda: _text("COGNITO_USER_POOL_ID"))
    cognito_client_id: str = field(default_factory=lambda: _text("COGNITO_CLIENT_ID"))

    # Envelope encryption of phone numbers: KMS when a key is set, else a local key
    kms_key_id: str = field(default_factory=lambda: _text("KMS_KEY_ID"))
    local_data_key: str = field(default_factory=lambda: _text("LOCAL_DATA_KEY"))

    # Phone calls (End User Messaging SMS and Voice v2)
    voice_origination_identity: str = field(default_factory=lambda: _text("VOICE_ORIGINATION_IDENTITY"))
    voice_configuration_set: str = field(default_factory=lambda: _text("VOICE_CONFIGURATION_SET"))
    voice_id: str = field(default_factory=lambda: _text("VOICE_ID", "JOANNA"))
    call_message_template: str = field(default_factory=lambda: _text(
        "CALL_MESSAGE_TEMPLATE",
        "NIRIKSHA critical alert. Node {node}, {hazard}. Open the dashboard to acknowledge."))
    call_escalation_template: str = field(default_factory=lambda: _text(
        "CALL_ESCALATION_TEMPLATE",
        "NIRIKSHA escalation. Node {node}, {hazard}, is still not acknowledged. Open the dashboard now."))
    call_round_interval_sec: int = field(default_factory=lambda: _int("CALL_ROUND_INTERVAL_SEC", 120))
    call_max_rounds: int = field(default_factory=lambda: _int("CALL_MAX_ROUNDS", 3))
    critical_alert_queue_url: str = field(default_factory=lambda: _text("CRITICAL_ALERT_QUEUE_URL"))
    call_rounds_queue_url: str = field(default_factory=lambda: _text("CALL_ROUNDS_QUEUE_URL"))

    # Bedrock assistant
    bedrock_model_id: str = field(default_factory=lambda: _text("BEDROCK_MODEL_ID"))
    bedrock_guardrail_id: str = field(default_factory=lambda: _text("BEDROCK_GUARDRAIL_ID"))
    bedrock_guardrail_version: str = field(default_factory=lambda: _text("BEDROCK_GUARDRAIL_VERSION", "DRAFT"))

    @property
    def calls_enabled(self) -> bool:
        return bool(self.voice_origination_identity)


aws_settings = AwsSettings()
