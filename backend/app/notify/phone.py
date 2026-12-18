"""
Phone number parsing. `phonenumbers` (Google libphonenumber metadata) is used
because a regex can check the E.164 shape but not whether a number is valid for
its country, and operators type Indian numbers without the +91 prefix.
"""
import hashlib
import hmac
import os
import secrets

import phonenumbers

DEFAULT_REGION = os.getenv("PHONE_DEFAULT_REGION", "IN").strip().upper() or "IN"
CODE_DIGITS = 6


def to_e164(raw: str, region: str = DEFAULT_REGION) -> str:
    """'98765 43210' or '+91 98765-43210' -> '+919876543210'. Raises ValueError for anything not dialable."""
    text = (raw or "").strip()
    if not text or len(text) > 32:
        raise ValueError("Enter a phone number.")
    try:
        number = phonenumbers.parse(text, region)
    except phonenumbers.NumberParseException as exc:
        raise ValueError("That is not a phone number.") from exc
    if not phonenumbers.is_valid_number(number):
        raise ValueError("That phone number is not valid for its country.")
    return phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.E164)


def last4(e164: str) -> str:
    return e164[-4:]


def new_code() -> str:
    return f"{secrets.randbelow(10 ** CODE_DIGITS):0{CODE_DIGITS}d}"


def hash_code(code: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha512", code.encode(), salt, 50_000)
    return f"{salt.hex()}:{digest.hex()}"


def code_matches(code: str, stored: str) -> bool:
    try:
        salt_hex, _ = stored.split(":", 1)
        expected = hash_code(code.strip(), bytes.fromhex(salt_hex))
    except ValueError:
        return False
    return hmac.compare_digest(expected, stored)


def spoken_code(code: str) -> str:
    """Digits read one by one, twice, so a text-to-speech voice does not say 'one hundred twenty...'."""
    digits = ", ".join(code)
    return f"Your NIRIKSHA verification code is {digits}. Again: {digits}."
