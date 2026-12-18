"""
Kinesis -> analytics -> PostgreSQL, Valkey pub/sub and the critical-alert queue.

Records of one shard arrive in order and Kinesis is partitioned by node uid, so
each node's packets are analysed in order with its own state. The pipeline is
the one main.ingest_packet runs: normalise, Kalman, EWMA/CUSUM, IsolationForest,
fusion on the raw readings, then one executemany for the whole batch.

A failing record is reported through ReportBatchItemFailures and processing stops
there, so Lambda retries from that record and no node's order is broken.
"""
import base64
import json
import logging
import os
import time
from typing import Any, Dict, Optional

from . import runtime  # noqa: F401  (adds backend/ to the import path)
from app.aws.settings import aws_settings
from app.core.wire import hazard_status, to_wire
from app.db.alerts_repo import NEW, store_alert
from app.db.buffer import buffer_insert_telemetry, flush_buffer_now
from app.db.nodes_repo import load_layout, save_layout
from app.nodes import NodeRegistry
from app.notify.queue import enqueue_critical_alert
from app.protocols.normalizer import apply_capabilities, normalize_mesh_packet
from app.protocols.stream_source import STREAMS, stream_of

from .state_store import NodeState, StateStore

logger = logging.getLogger("lambdas.ingest")

RAW_KEYS = ("water_depth", "voltage", "current_a")
LAYOUT_REFRESH_SEC = 60


def _water_limit() -> Optional[float]:
    try:
        value = float(os.getenv("WATER_WARNING_CM", ""))
    except ValueError:
        return None
    return value if value > 0 else None


class IngestWorker:
    def __init__(self, store: StateStore, registry: Optional[NodeRegistry] = None,
                 default_stream: str = "", water_limit_cm: Optional[float] = None, config=aws_settings):
        self.store = store
        self.registry = registry or NodeRegistry()
        self.default_stream = default_stream or os.getenv("STREAM_SOURCE", "serial").strip().lower()
        self.water_limit_cm = water_limit_cm
        self.config = config
        self._layout_loaded_at = 0.0

    async def _refresh_layout(self):
        """Site Setup edits are made in the API; workers pick them up within a minute."""
        if time.monotonic() - self._layout_loaded_at > LAYOUT_REFRESH_SEC:
            await load_layout(self.registry)
            self._layout_loaded_at = time.monotonic()

    async def _active_stream(self) -> str:
        active = await self.store.active_stream(self.default_stream)
        seen = await self.store.last_seen_stream()
        if seen != active:
            # Filters learn from their input, so nothing carries across a stream switch
            for stream in STREAMS:
                if stream != active:
                    await self.store.clear_stream(stream)
            await self.store.mark_seen_stream(active)
        return active

    @staticmethod
    def decode(record: Dict[str, Any]) -> Dict[str, Any]:
        return json.loads(base64.b64decode(record["kinesis"]["data"]))

    async def analyse(self, data: Dict[str, Any], stream: str) -> Optional[Dict[str, Any]]:
        topic = str(data.pop("topic", "") or "")
        packet = normalize_mesh_packet(data, source=f"{stream.upper()}:{topic or 'iot'}", seq=int(data.get("seq") or 1))
        node = self.registry.resolve(packet)
        if node is None:
            return None
        if self.registry.dirty:
            await save_layout(self.registry)
            self.registry.dirty = False
        uid = node.uid
        packet["pole_id"] = uid
        apply_capabilities(packet, node.sensors)

        state: NodeState = await self.store.load(stream, uid)
        raw = {key: packet.get(key) for key in RAW_KEYS}
        for key in RAW_KEYS:
            packet[key] = state.kalman.filter_value(uid, key, packet.get(key))
        diag = state.anomaly.analyze_sensor(uid, "voltage", packet.get("voltage"))
        if diag["is_anomaly"]:
            packet["voltage_anomaly"] = diag
        ml = state.forest.score_packet(uid, packet)
        packet["anomaly_score"] = ml["anomaly_score"]
        packet["is_ml_anomaly"] = ml["is_anomaly"]
        as_measured = {**packet, **raw}
        hazards = state.fusion.evaluate_hazards(as_measured, self.water_limit_cm)
        packet["electrocution_risk_index"] = as_measured.get("electrocution_risk_index")
        packet["status"] = hazard_status(as_measured)
        await self.store.save(stream, uid, state)

        for hazard in hazards:
            outcome, alert = await store_alert(
                pole_id=hazard["pole_id"], alert_type=hazard["alert_type"], severity=hazard["severity"],
                title=hazard["title"], description=hazard["description"], trigger_value=hazard.get("trigger_value"),
                unit=hazard.get("unit", ""), source=stream)
            if outcome == NEW and alert:
                await self.store.publish(stream, {"type": "NEW_ALERT", "alert": alert})
                await enqueue_critical_alert(alert, self.config)

        await buffer_insert_telemetry(packet)
        await self.store.publish(stream, to_wire(packet, self.registry))
        return packet

    async def process(self, event: Dict[str, Any]) -> Dict[str, Any]:
        await runtime.ensure_database()
        await self._refresh_layout()
        active = await self._active_stream()
        failures = []
        dropped = 0
        try:
            for record in event.get("Records", []):
                try:
                    data = self.decode(record)
                    stream = stream_of(str(data.pop("stream", "")))
                    if stream != active:
                        dropped += 1
                        continue
                    await self.analyse(data, stream)
                except (ValueError, KeyError, TypeError) as exc:
                    # A malformed record can never succeed; skip it rather than block the shard
                    logger.warning(f"Skipped malformed record {record.get('kinesis', {}).get('sequenceNumber')}: {exc}")
                except Exception as exc:
                    logger.error(f"Record failed, retrying from it: {type(exc).__name__}: {exc}")
                    failures.append({"itemIdentifier": record["kinesis"]["sequenceNumber"]})
                    break
        finally:
            await flush_buffer_now()
        if dropped:
            logger.info(f"Dropped {dropped} records from the inactive stream.")
        return {"batchItemFailures": failures}


_worker: Optional[IngestWorker] = None


def _default_worker() -> IngestWorker:
    from .state_store import ValkeyStateStore

    url = os.environ["VALKEY_URL"]
    key = os.environ["STATE_SIGNING_KEY"].encode()
    return IngestWorker(ValkeyStateStore.from_url(url, key), water_limit_cm=_water_limit())


def handler(event, context):
    global _worker
    if _worker is None:
        _worker = _default_worker()
    worker = _worker
    return runtime.run(lambda: worker.process(event))
