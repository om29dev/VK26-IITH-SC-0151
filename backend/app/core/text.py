"""Keeps generated text to plain punctuation. Model output is not trusted to do this."""
import re

# Written as escapes so this file passes the same check it enforces
_REPLACEMENTS = (
    (re.compile("[ \t]*\u2014[ \t]*"), ", "),
    (re.compile("\u2013"), "-"),
    (re.compile("[\u2192\u21d2]"), "to"),
    (re.compile("[\u2022\u25cf]"), "-"),
    (re.compile("\u00b7"), ","),
    (re.compile("\u2265"), ">="),
    (re.compile("\u2264"), "<="),
    (re.compile("[\u2600-\u27bf\ufe0f\U0001f300-\U0001faff]"), ""),
)


def plain_text(text: str) -> str:
    for pattern, replacement in _REPLACEMENTS:
        text = pattern.sub(replacement, text)
    return text
