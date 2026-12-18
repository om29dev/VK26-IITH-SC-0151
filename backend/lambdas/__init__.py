"""
AWS Lambda handlers. Each deployment package holds backend/app next to this
folder, so the handlers reuse the API's own normaliser, analytics and repositories.
"""
import sys
from pathlib import Path

_BACKEND = str(Path(__file__).resolve().parent.parent)
if _BACKEND not in sys.path:
    sys.path.insert(0, _BACKEND)
