"""Phone numbers at rest: envelope encryption with a local key and with KMS (stubbed)."""
import base64
import os

import boto3
import pytest
from botocore.stub import Stubber
from cryptography.exceptions import InvalidTag

from app.aws import envelope
from app.aws.envelope import EncryptionUnavailable, EnvelopeCipher, KmsKeyWrapper, LocalKeyWrapper, build_cipher
from app.aws.settings import AwsSettings
from app.notify.phone import code_matches, hash_code, last4, new_code, spoken_code, to_e164

KEY_ARN = "arn:aws:kms:ap-south-1:123456789012:key/11111111-2222-3333-4444-555555555555"


def local_key() -> str:
    return base64.b64encode(os.urandom(32)).decode()


def test_local_envelope_round_trip_and_no_plaintext():
    cipher = EnvelopeCipher(LocalKeyWrapper(local_key()))
    sealed = cipher.encrypt("+919876543210")
    assert sealed.startswith("v1.local.") and "9876543210" not in sealed
    assert cipher.decrypt(sealed) == "+919876543210"
    assert cipher.encrypt("+919876543210") != sealed, "every value gets its own data key and nonce"


def test_local_envelope_rejects_other_keys_and_tampering():
    sealed = EnvelopeCipher(LocalKeyWrapper(local_key())).encrypt("+919876543210")
    with pytest.raises(InvalidTag):
        EnvelopeCipher(LocalKeyWrapper(local_key())).decrypt(sealed)
    with pytest.raises(ValueError):
        EnvelopeCipher(LocalKeyWrapper(local_key())).decrypt("plain text")
    with pytest.raises(ValueError, match="sealed with 'kms'"):
        EnvelopeCipher(LocalKeyWrapper(local_key())).decrypt(sealed.replace("v1.local.", "v1.kms.", 1))


@pytest.mark.parametrize("bad", ["not base64!", base64.b64encode(b"short").decode()])
def test_bad_local_keys_are_refused(bad):
    with pytest.raises(EncryptionUnavailable):
        LocalKeyWrapper(bad)


def test_kms_envelope_uses_generate_data_key_and_caches_decrypt():
    kms = boto3.client("kms", region_name="ap-south-1", aws_access_key_id="x", aws_secret_access_key="x")
    data_key, wrapped = os.urandom(32), b"wrapped-by-kms"
    context = {"purpose": "niriksha-phone"}
    with Stubber(kms) as stub:
        stub.add_response("generate_data_key", {"Plaintext": data_key, "CiphertextBlob": wrapped, "KeyId": KEY_ARN},
                          {"KeyId": KEY_ARN, "KeySpec": "AES_256", "EncryptionContext": context})
        stub.add_response("decrypt", {"Plaintext": data_key, "KeyId": KEY_ARN},
                          {"CiphertextBlob": wrapped, "EncryptionContext": context})
        writer = EnvelopeCipher(KmsKeyWrapper(KEY_ARN, client=kms))
        sealed = writer.encrypt("+919876543210")
        reader = EnvelopeCipher(KmsKeyWrapper(KEY_ARN, client=kms))
        assert reader.decrypt(sealed) == "+919876543210"
        assert reader.decrypt(sealed) == "+919876543210", "second read uses the cached data key"
        stub.assert_no_pending_responses()
    assert sealed.startswith("v1.kms.")


def test_cipher_selection_prefers_kms_then_local_then_refuses():
    assert isinstance(build_cipher(AwsSettings(kms_key_id=KEY_ARN)).wrapper, KmsKeyWrapper)
    assert isinstance(build_cipher(AwsSettings(kms_key_id="", local_data_key=local_key())).wrapper, LocalKeyWrapper)
    with pytest.raises(EncryptionUnavailable):
        build_cipher(AwsSettings(kms_key_id="", local_data_key=""))
    envelope.set_cipher(None)


@pytest.mark.parametrize("typed, e164", [
    ("9876543210", "+919876543210"),
    ("+91 98765-43210", "+919876543210"),
    ("098765 43210", "+919876543210"),
    ("+1 650 253 0000", "+16502530000"),
])
def test_phone_numbers_are_normalised_to_e164(typed, e164):
    assert to_e164(typed) == e164
    assert last4(e164) == e164[-4:]


@pytest.mark.parametrize("bad", ["", "12345", "call me", "+91 12345", "9" * 40])
def test_invalid_numbers_are_refused(bad):
    with pytest.raises(ValueError):
        to_e164(bad)


def test_codes_are_hashed_salted_and_read_digit_by_digit():
    code = new_code()
    assert len(code) == 6 and code.isdigit()
    stored = hash_code(code)
    assert code not in stored and stored != hash_code(code)
    assert code_matches(code, stored) and not code_matches("000000" if code != "000000" else "111111", stored)
    assert not code_matches(code, "garbage")
    assert spoken_code("123456").count("1, 2, 3, 4, 5, 6") == 2
