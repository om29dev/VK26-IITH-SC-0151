"""
Envelope encryption for values that must never sit in the database as plain text
(phone numbers). Each value gets its own AES-256-GCM data key; the data key is
stored next to the ciphertext, wrapped either by KMS or, for local development,
by a key held in the environment. The database server never sees a key.

Stored form: ``v1.<kms|local>.<wrapped key>.<nonce>.<ciphertext>`` (urlsafe base64).
"""
import base64
import binascii
import os
from collections import OrderedDict
from typing import Optional, Protocol

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .clients import aws_client
from .settings import AwsSettings, aws_settings

VERSION = "v1"
_CONTEXT = {"purpose": "niriksha-phone"}
_AAD = b"niriksha-phone"


class EncryptionUnavailable(RuntimeError):
    """No KMS key and no local key are configured."""


class KeyWrapper(Protocol):
    name: str

    def new_data_key(self) -> tuple[bytes, bytes]:
        """Returns (plaintext key, wrapped key)."""

    def unwrap(self, wrapped: bytes) -> bytes: ...


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class LocalKeyWrapper:
    """Development only: the key encryption key comes from LOCAL_DATA_KEY."""

    name = "local"

    def __init__(self, master_key_b64: str):
        try:
            key = base64.b64decode(master_key_b64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise EncryptionUnavailable("LOCAL_DATA_KEY is not valid base64.") from exc
        if len(key) != 32:
            raise EncryptionUnavailable("LOCAL_DATA_KEY must decode to 32 bytes.")
        self._kek = AESGCM(key)

    def new_data_key(self) -> tuple[bytes, bytes]:
        data_key = AESGCM.generate_key(bit_length=256)
        nonce = os.urandom(12)
        return data_key, nonce + self._kek.encrypt(nonce, data_key, _AAD)

    def unwrap(self, wrapped: bytes) -> bytes:
        return self._kek.decrypt(wrapped[:12], wrapped[12:], _AAD)


class KmsKeyWrapper:
    """Data keys from KMS GenerateDataKey; unwrapped keys are cached so reads do not call KMS each time."""

    name = "kms"
    _CACHE_SIZE = 256

    def __init__(self, key_id: str, client=None):
        self.key_id = key_id
        self._client = client
        self._cache: "OrderedDict[bytes, bytes]" = OrderedDict()

    @property
    def client(self):
        if self._client is None:
            self._client = aws_client("kms")
        return self._client

    def new_data_key(self) -> tuple[bytes, bytes]:
        resp = self.client.generate_data_key(KeyId=self.key_id, KeySpec="AES_256", EncryptionContext=_CONTEXT)
        return resp["Plaintext"], resp["CiphertextBlob"]

    def unwrap(self, wrapped: bytes) -> bytes:
        cached = self._cache.get(wrapped)
        if cached is not None:
            self._cache.move_to_end(wrapped)
            return cached
        key = self.client.decrypt(CiphertextBlob=wrapped, EncryptionContext=_CONTEXT)["Plaintext"]
        self._cache[wrapped] = key
        if len(self._cache) > self._CACHE_SIZE:
            self._cache.popitem(last=False)
        return key


class EnvelopeCipher:
    def __init__(self, wrapper: KeyWrapper):
        self.wrapper = wrapper

    def encrypt(self, plaintext: str) -> str:
        data_key, wrapped = self.wrapper.new_data_key()
        nonce = os.urandom(12)
        sealed = AESGCM(data_key).encrypt(nonce, plaintext.encode("utf-8"), _AAD)
        return ".".join((VERSION, self.wrapper.name, _b64(wrapped), _b64(nonce), _b64(sealed)))

    def decrypt(self, token: str) -> str:
        try:
            version, mode, wrapped, nonce, sealed = token.split(".")
        except ValueError as exc:
            raise ValueError("Not an encrypted value.") from exc
        if version != VERSION or mode != self.wrapper.name:
            raise ValueError(f"Value was sealed with '{mode}', this server uses '{self.wrapper.name}'.")
        data_key = self.wrapper.unwrap(_unb64(wrapped))
        return AESGCM(data_key).decrypt(_unb64(nonce), _unb64(sealed), _AAD).decode("utf-8")


_cipher: Optional[EnvelopeCipher] = None


def build_cipher(config: AwsSettings) -> EnvelopeCipher:
    if config.kms_key_id:
        return EnvelopeCipher(KmsKeyWrapper(config.kms_key_id))
    if config.local_data_key:
        return EnvelopeCipher(LocalKeyWrapper(config.local_data_key))
    raise EncryptionUnavailable("Set KMS_KEY_ID (AWS) or LOCAL_DATA_KEY (local) to store phone numbers.")


def get_cipher() -> EnvelopeCipher:
    global _cipher
    if _cipher is None:
        _cipher = build_cipher(aws_settings)
    return _cipher


def set_cipher(cipher: Optional[EnvelopeCipher]):
    """Tests and the Lambda handlers install their own cipher."""
    global _cipher
    _cipher = cipher
