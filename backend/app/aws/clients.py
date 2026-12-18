"""One cached boto3 client per service; boto3 clients are thread safe and slow to build."""
import threading
from typing import Any, Dict, Tuple

from botocore.config import Config

from .settings import aws_settings

_RETRIES = Config(retries={"mode": "standard", "max_attempts": 3}, connect_timeout=3, read_timeout=60)
_clients: Dict[Tuple[str, str], Any] = {}
_lock = threading.Lock()


def aws_client(service: str, region: str = "") -> Any:
    import boto3

    region = region or aws_settings.region or None
    key = (service, region or "")
    with _lock:
        if key not in _clients:
            _clients[key] = boto3.client(service, region_name=region, config=_RETRIES)
        return _clients[key]


def reset_clients():
    with _lock:
        _clients.clear()
