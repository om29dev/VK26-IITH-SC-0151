import asyncio
from unittest.mock import MagicMock

from app.aws.settings import AwsSettings
from app.notify.notifier import VoiceNotifier


def test_calls_enabled_depends_on_voice_origination_identity():
    disabled = AwsSettings(voice_origination_identity="")
    enabled = AwsSettings(voice_origination_identity="arn:aws:sms-voice:ap-south-1:123456789012:phone-number/phone-1")

    assert disabled.calls_enabled is False
    assert enabled.calls_enabled is True


def test_voice_notifier_sends_expected_request():
    fake_client = MagicMock()
    fake_client.send_voice_message.return_value = {"MessageId": "msg-123"}
    config = AwsSettings(
        voice_origination_identity="arn:aws:sms-voice:ap-south-1:123456789012:phone-number/phone-1",
        voice_id="MATTHEW",
        voice_configuration_set="niriksha-voice",
    )
    notifier = VoiceNotifier(config, client=fake_client)

    message_id = asyncio.run(
        notifier.call(
            "+15550100001",
            "NIRIKSHA critical alert. Node 1, voltage hazard.",
            {"alert_id": "42", "round": "1"},
        )
    )

    assert message_id == "msg-123"
    fake_client.send_voice_message.assert_called_once_with(
        DestinationPhoneNumber="+15550100001",
        OriginationIdentity="arn:aws:sms-voice:ap-south-1:123456789012:phone-number/phone-1",
        MessageBody="NIRIKSHA critical alert. Node 1, voltage hazard.",
        MessageBodyTextType="TEXT",
        VoiceId="MATTHEW",
        ConfigurationSetName="niriksha-voice",
        Context={"alert_id": "42", "round": "1"},
    )


def test_voice_notifier_omits_optional_fields_when_unset():
    fake_client = MagicMock()
    fake_client.send_voice_message.return_value = {"MessageId": "msg-456"}
    config = AwsSettings(
        voice_origination_identity="+15550100002",
        voice_id="JOANNA",
        voice_configuration_set="",
    )
    notifier = VoiceNotifier(config, client=fake_client)

    message_id = asyncio.run(notifier.call("+15550100001", "Test alert"))

    assert message_id == "msg-456"
    fake_client.send_voice_message.assert_called_once_with(
        DestinationPhoneNumber="+15550100001",
        OriginationIdentity="+15550100002",
        MessageBody="Test alert",
        MessageBodyTextType="TEXT",
        VoiceId="JOANNA",
    )


def test_voice_notifier_starts_and_confirms_destination_verification():
    fake_client = MagicMock()
    fake_client.describe_verified_destination_numbers.side_effect = [
        {"VerifiedDestinationNumbers": []},
        {"VerifiedDestinationNumbers": [{"VerifiedDestinationNumberId": "vdn-1", "Status": "PENDING"}]},
    ]
    fake_client.create_verified_destination_number.return_value = {
        "VerifiedDestinationNumberId": "vdn-1",
        "Status": "PENDING",
    }
    fake_client.verify_destination_number.return_value = {"Status": "VERIFIED"}

    notifier = VoiceNotifier(AwsSettings(voice_origination_identity="+15550100002"), client=fake_client)

    started = asyncio.run(notifier.start_destination_verification("+15550100001", channel="VOICE"))
    assert started == {"status": "PENDING", "verified_destination_number_id": "vdn-1"}
    fake_client.create_verified_destination_number.assert_called_once_with(DestinationPhoneNumber="+15550100001")
    fake_client.send_destination_number_verification_code.assert_called_once_with(
        VerifiedDestinationNumberId="vdn-1",
        VerificationChannel="VOICE",
        OriginationIdentity="+15550100002",
    )

    confirmed = asyncio.run(notifier.confirm_destination_verification("+15550100001", "123456"))
    assert confirmed == "VERIFIED"
    fake_client.verify_destination_number.assert_called_once_with(
        VerifiedDestinationNumberId="vdn-1",
        VerificationCode="123456",
    )
