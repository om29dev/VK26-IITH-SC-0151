"""
How a message reaches a phone. AWS: End User Messaging SMS and Voice v2
SendVoiceMessage (Polly text-to-speech). Locally: nothing is dialled, the call is logged.
"""
import asyncio
import logging
import uuid
from typing import Dict, Optional, Protocol

from botocore.exceptions import ClientError

from app.aws.clients import aws_client
from app.aws.settings import AwsSettings, aws_settings

logger = logging.getLogger("notify")


class Notifier(Protocol):
    async def call(self, phone_e164: str, text: str, context: Optional[Dict[str, str]] = None) -> str:
        """Places a voice call; returns the provider message id. Raises on failure."""


class LogNotifier:
    """Local development. Verification codes are printed so a developer can finish the flow."""

    def __init__(self):
        self.sent = []

    async def call(self, phone_e164: str, text: str, context: Optional[Dict[str, str]] = None) -> str:
        message_id = f"local-{uuid.uuid4()}"
        self.sent.append((phone_e164, text))
        logger.info(f"[no calls in local mode] would call ***{phone_e164[-4:]}: {text}")
        return message_id

    async def start_destination_verification(self, phone_e164: str, channel: str = "VOICE") -> Dict[str, str]:
        logger.info(f"[no calls in local mode] would start AWS destination verification for ***{phone_e164[-4:]} via {channel}")
        return {"status": "VERIFIED", "verified_destination_number_id": "local"}

    async def confirm_destination_verification(self, phone_e164: str, code: str) -> str:
        # Local mode skips AWS verification and marks the destination as verified immediately.
        logger.info(f"[no calls in local mode] would confirm AWS destination verification for ***{phone_e164[-4:]}")
        return "VERIFIED"


class VoiceNotifier:
    def __init__(self, config: AwsSettings, client=None):
        self.config = config
        self._client = client

    @property
    def client(self):
        if self._client is None:
            self._client = aws_client("pinpoint-sms-voice-v2")
        return self._client

    def _send(self, phone_e164: str, text: str, context: Optional[Dict[str, str]]) -> str:
        request = {
            "DestinationPhoneNumber": phone_e164,
            "OriginationIdentity": self.config.voice_origination_identity,
            "MessageBody": text,
            "MessageBodyTextType": "TEXT",
            "VoiceId": self.config.voice_id,
        }
        if self.config.voice_configuration_set:
            request["ConfigurationSetName"] = self.config.voice_configuration_set
        if context:
            request["Context"] = context
        return self.client.send_voice_message(**request)["MessageId"]

    async def call(self, phone_e164: str, text: str, context: Optional[Dict[str, str]] = None) -> str:
        return await asyncio.to_thread(self._send, phone_e164, text, context)

    def _start_destination_verification(self, phone_e164: str, channel: str) -> Dict[str, str]:
        try:
            existing = self.client.describe_verified_destination_numbers(
                DestinationPhoneNumbers=[phone_e164]
            ).get("VerifiedDestinationNumbers", [])
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") != "ResourceNotFoundException":
                raise
            existing = []
        if existing:
            entry = existing[0]
        else:
            entry = self.client.create_verified_destination_number(DestinationPhoneNumber=phone_e164)
        vid = entry["VerifiedDestinationNumberId"]
        status = entry.get("Status", "PENDING")
        if status != "VERIFIED":
            req = {
                "VerifiedDestinationNumberId": vid,
                "VerificationChannel": channel,
            }
            if self.config.voice_origination_identity:
                req["OriginationIdentity"] = self.config.voice_origination_identity
            try:
                self.client.send_destination_number_verification_code(**req)
            except ClientError as exc:
                if (
                    "OriginationIdentity" in req
                    and exc.response.get("Error", {}).get("Code") == "ValidationException"
                    and "INVALID_IDENTITY_FOR_DESTINATION_COUNTRY" in str(exc)
                ):
                    req.pop("OriginationIdentity")
                    self.client.send_destination_number_verification_code(**req)
                else:
                    raise
        return {"status": status, "verified_destination_number_id": vid}

    async def start_destination_verification(self, phone_e164: str, channel: str = "VOICE") -> Dict[str, str]:
        return await asyncio.to_thread(self._start_destination_verification, phone_e164, channel)

    def _confirm_destination_verification(self, phone_e164: str, code: str) -> str:
        existing = self.client.describe_verified_destination_numbers(
            DestinationPhoneNumbers=[phone_e164]
        ).get("VerifiedDestinationNumbers", [])
        if not existing:
            raise ValueError("Destination phone number is not registered for AWS verification.")
        vid = existing[0]["VerifiedDestinationNumberId"]
        result = self.client.verify_destination_number(
            VerifiedDestinationNumberId=vid,
            VerificationCode=code,
        )
        return result.get("Status", "VERIFIED")

    async def confirm_destination_verification(self, phone_e164: str, code: str) -> str:
        return await asyncio.to_thread(self._confirm_destination_verification, phone_e164, code)


_notifier: Optional[Notifier] = None


def get_notifier() -> Notifier:
    global _notifier
    if _notifier is None:
        _notifier = VoiceNotifier(aws_settings) if aws_settings.calls_enabled else LogNotifier()
    return _notifier


def set_notifier(notifier: Optional[Notifier]):
    global _notifier
    _notifier = notifier
