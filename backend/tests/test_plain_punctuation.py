"""Nothing a person reads may contain dashes, arrows, bullets, middle dots or emoji."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# Built from code points so this file passes its own check
_SINGLE = (0x2013, 0x2014, 0x2022, 0x2025, 0x2026, 0x25CF, 0x00B7, 0x2264, 0x2265)
_RANGES = ((0x2190, 0x21FF), (0x2600, 0x27BF), (0x1F300, 0x1FAFF))
BANNED = re.compile(
    "[" + "".join(map(chr, _SINGLE)) + "".join(f"{chr(a)}-{chr(b)}" for a, b in _RANGES) + "]"
)

SOURCES = (
    "backend/app/**/*.py", "backend/app/**/*.md", "backend/scripts/*.py", "backend/tests/*.py", "backend/README.md",
    "frontend/src/**/*.ts", "frontend/src/**/*.tsx", "frontend/src/**/*.css", "frontend/e2e/**/*.ts",
    "frontend/e2e/**/*.mjs", "frontend/index.html", "frontend/README.md", "shared/*.json", "*.md",
    ".github/workflows/*.yml",
)


def test_no_fancy_punctuation_in_code_or_docs():
    found = []
    for pattern in SOURCES:
        for path in ROOT.glob(pattern):
            for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                for character in BANNED.findall(line):
                    found.append(f"{path.relative_to(ROOT)}:{number} U+{ord(character):04X}")
    assert not found, "\n".join(found[:40])
