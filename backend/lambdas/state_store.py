"""
Per-node filter state for stateless ingest workers.

Kalman, EWMA/CUSUM, IsolationForest and the tilt debounce learn from every packet,
so the state of a node travels with it: loaded before its packets are analysed,
saved after. Keys are ``state:{stream}:{uid}``; the active stream is ``stream:active``.

Values are pickled analytics objects, so each one is signed (HMAC-SHA512) and a
value that fails the check is discarded instead of unpickled.
"""
import hashlib
import hmac
import json
import pickle
from dataclasses import dataclass, field
from typing import Any, Dict, Optional, Protocol

from app.analytics import AnomalyDetectorBank, MultiSensorFusionEngine, PoleIsolationForestBank, PoleKalmanBank

ACTIVE_KEY = "stream:active"
SEEN_KEY = "stream:worker-seen"
STATE_TTL_SEC = 7 * 24 * 3600


@dataclass
class NodeState:
    """The same banks main.py keeps for every node, holding only this node."""

    kalman: PoleKalmanBank = field(default_factory=PoleKalmanBank)
    anomaly: AnomalyDetectorBank = field(default_factory=AnomalyDetectorBank)
    forest: PoleIsolationForestBank = field(default_factory=PoleIsolationForestBank)
    fusion: MultiSensorFusionEngine = field(default_factory=MultiSensorFusionEngine)


def state_key(stream: str, uid: int) -> str:
    return f"state:{stream}:{uid}"


class StateStore(Protocol):
    async def active_stream(self, default: str) -> str: ...

    async def load(self, stream: str, uid: int) -> NodeState: ...

    async def save(self, stream: str, uid: int, state: NodeState): ...

    async def clear_stream(self, stream: str): ...

    async def last_seen_stream(self) -> Optional[str]: ...

    async def mark_seen_stream(self, stream: str): ...

    async def publish(self, stream: str, document: Dict[str, Any]): ...


class MemoryStateStore:
    """Tests, and a single worker without Valkey."""

    def __init__(self, active: Optional[str] = None):
        self.active = active
        self.states: Dict[str, NodeState] = {}
        self.published: Dict[str, list] = {}
        self.seen: Optional[str] = None

    async def active_stream(self, default: str) -> str:
        return self.active or default

    async def load(self, stream: str, uid: int) -> NodeState:
        return self.states.get(state_key(stream, uid)) or NodeState()

    async def save(self, stream: str, uid: int, state: NodeState):
        self.states[state_key(stream, uid)] = state

    async def clear_stream(self, stream: str):
        for key in [k for k in self.states if k.startswith(f"state:{stream}:")]:
            del self.states[key]

    async def last_seen_stream(self) -> Optional[str]:
        return self.seen

    async def mark_seen_stream(self, stream: str):
        self.seen = stream

    async def publish(self, stream: str, document: Dict[str, Any]):
        self.published.setdefault(stream, []).append(document)


class ValkeyStateStore:
    def __init__(self, client: Any, signing_key: bytes):
        if len(signing_key) < 32:
            raise ValueError("STATE_SIGNING_KEY must be at least 32 bytes.")
        self.client = client
        self._key = signing_key

    @classmethod
    def from_url(cls, url: str, signing_key: bytes) -> "ValkeyStateStore":
        from valkey.asyncio import Valkey

        return cls(Valkey.from_url(url, socket_timeout=2.0), signing_key)

    def _sign(self, payload: bytes) -> bytes:
        return hmac.new(self._key, payload, hashlib.sha512).digest() + payload

    def _open(self, blob: bytes) -> Optional[NodeState]:
        mac, payload = blob[:64], blob[64:]
        if not hmac.compare_digest(mac, hmac.new(self._key, payload, hashlib.sha512).digest()):
            return None
        # Only bytes this worker fleet signed are unpickled: the HMAC above proves they came from us
        state = pickle.loads(payload)
        return state if isinstance(state, NodeState) else None

    @staticmethod
    def _text(value: Any) -> Optional[str]:
        return value.decode() if isinstance(value, bytes) else value

    async def active_stream(self, default: str) -> str:
        return self._text(await self.client.get(ACTIVE_KEY)) or default

    async def load(self, stream: str, uid: int) -> NodeState:
        blob = await self.client.get(state_key(stream, uid))
        return (self._open(blob) if blob else None) or NodeState()

    async def save(self, stream: str, uid: int, state: NodeState):
        await self.client.set(state_key(stream, uid), self._sign(pickle.dumps(state)), ex=STATE_TTL_SEC)

    async def clear_stream(self, stream: str):
        keys = [key async for key in self.client.scan_iter(match=f"state:{stream}:*", count=500)]
        if keys:
            await self.client.delete(*keys)

    async def last_seen_stream(self) -> Optional[str]:
        return self._text(await self.client.get(SEEN_KEY))

    async def mark_seen_stream(self, stream: str):
        await self.client.set(SEEN_KEY, stream)

    async def publish(self, stream: str, document: Dict[str, Any]):
        await self.client.publish(f"packets:{stream}", json.dumps(document, default=str))
