import json
import asyncio
import logging
from typing import Callable, Optional, Dict, Any
import aiomqtt
from app.core.config import settings
from app.core.runtime_settings import runtime_settings
from app.protocols.normalizer import normalize_mesh_packet

logger = logging.getLogger("protocols.mqtt")


class MqttManager:
    """Manages asynchronous MQTT broker connection, topic subscriptions, and telemetry ingestion."""

    def __init__(
        self,
        broadcast_callback: Optional[Callable[[Dict[str, Any]], Any]] = None
    ):
        self.broadcast_callback = broadcast_callback
        self.host = settings.MQTT_HOST
        self.port = settings.MQTT_PORT
        self.topic = settings.MQTT_TOPIC
        self.username = settings.MQTT_USERNAME
        self.password = settings.MQTT_PASSWORD
        self.client_id = settings.MQTT_CLIENT_ID
        self.is_enabled = settings.MQTT_ENABLED

        self.is_running = False
        self.is_connected = False
        self.last_error = ""
        self.seq = 1
        self.client: Optional[aiomqtt.Client] = None
        self._session_task: Optional[asyncio.Task] = None

    def save_config(self) -> bool:
        """Keeps the broker settings chosen in Settings for the next start."""
        payload = {
            "enabled": self.is_enabled,
            "host": self.host,
            "port": self.port,
            "topic": self.topic,
            "username": self.username,
            "password": self.password,
        }
        try:
            loop = asyncio.get_running_loop()
            from app.db.settings_repo import set_setting
            loop.create_task(set_setting("mqtt", payload))
        except RuntimeError:
            pass
        return runtime_settings.save("mqtt", payload)

    def _apply_saved_config(self, saved: Dict[str, Any]):
        if not saved:
            return
        for key in ("host", "topic"):
            if isinstance(saved.get(key), str) and saved[key].strip():
                setattr(self, key, saved[key].strip())
        if isinstance(saved.get("port"), int) and 0 < saved["port"] < 65536:
            self.port = saved["port"]
        for key in ("username", "password"):
            if key in saved and (saved[key] is None or isinstance(saved[key], str)):
                setattr(self, key, saved[key] or None)
        if isinstance(saved.get("enabled"), bool):
            self.is_enabled = saved["enabled"]

    def restore_config(self):
        """Puts back the broker settings last saved in Settings, over the .env defaults."""
        self._apply_saved_config(runtime_settings.load("mqtt"))

    async def restore_config_from_db(self):
        """Loads saved MQTT broker settings from PostgreSQL."""
        from app.db.settings_repo import get_setting
        saved = await get_setting("mqtt")
        if saved:
            self._apply_saved_config(saved)

    def get_status(self) -> Dict[str, Any]:
        """Returns current operational status of the MQTT client."""
        return {
            "enabled": self.is_enabled,
            "connected": self.is_connected,
            "host": self.host,
            "port": self.port,
            "topic": self.topic,
            "client_id": self.client_id,
            "last_error": self.last_error,
        }

    async def _run_session(self):
        async with aiomqtt.Client(
            hostname=self.host,
            port=self.port,
            username=self.username,
            password=self.password,
            identifier=self.client_id,
            timeout=5.0,
            tls_params=aiomqtt.TLSParameters(certfile=settings.MQTT_CLIENT_CERT, keyfile=settings.MQTT_CLIENT_KEY)
            if settings.MQTT_CLIENT_CERT else None,
        ) as client:
            self.client = client
            self.is_connected = True
            self.last_error = ""
            logger.info(f"Connected to MQTT broker [{self.host}:{self.port}]. Subscribing to '{self.topic}'...")

            await client.subscribe(self.topic)
            if self.topic != "telemetry/#":
                await client.subscribe("telemetry/#")

            async for message in client.messages:
                if not self.is_running:
                    break
                await self._process_message(message)

    async def run_loop(self):
        """Asynchronous subscription loop with automatic reconnection."""
        if not self.is_enabled:
            logger.info("MQTT telemetry ingestion is disabled in settings.")
            return

        self.is_running = True
        logger.info(f"MQTT service active: connecting to {self.host}:{self.port}, topic: {self.topic}")

        reconnect_interval = 2.0
        while self.is_running:
            try:
                self._session_task = asyncio.create_task(self._run_session())
                await self._session_task
                reconnect_interval = 2.0
            except asyncio.CancelledError:
                self.is_connected = False
                self.client = None
                # Only a cancel of the session itself means "reconnect". A cancel aimed at
                # this loop (shutdown, test teardown) must propagate or the task never ends.
                current = asyncio.current_task()
                if current is not None and current.cancelling():
                    raise
                if not self.is_running:
                    break
                logger.info("MQTT session reconnecting with updated configuration...")
                reconnect_interval = 2.0
            except (aiomqtt.MqttError, OSError) as e:
                self.is_connected = False
                self.client = None
                self.last_error = str(e)
                logger.warning(f"MQTT connection lost or unavailable ({self.host}:{self.port}): {e}. Retrying in {reconnect_interval:.0f}s...")
                await asyncio.sleep(reconnect_interval)
                reconnect_interval = min(reconnect_interval * 1.5, 30.0)
            except Exception as e:
                self.is_connected = False
                self.client = None
                self.last_error = str(e)
                logger.error(f"Unexpected MQTT worker error: {e}")
                await asyncio.sleep(5.0)
            finally:
                self._session_task = None

    def trigger_reconnect(self):
        """Cancels the active broker session so run_loop immediately reconnects with updated settings."""
        self.is_connected = False
        self.client = None
        if self._session_task and not self._session_task.done():
            self._session_task.cancel()

    async def _process_message(self, message: aiomqtt.Message):
        """Decodes raw MQTT payload and routes through packet normalizer."""
        try:
            payload_str = message.payload.decode("utf-8", errors="ignore").strip()
            if not payload_str:
                return

            data = json.loads(payload_str)
            if not isinstance(data, dict):
                return

            topic_str = str(message.topic)
            if "pole_id" not in data and "poles/" in topic_str:
                parts = topic_str.split("/")
                idx = parts.index("poles") + 1
                if idx < len(parts) and parts[idx].isdigit():
                    data["pole_id"] = int(parts[idx])

            source = f"MQTT:{topic_str}"
            pkt = normalize_mesh_packet(data, source=source, seq=self.seq)
            self.seq += 1

            if self.broadcast_callback:
                await self.broadcast_callback(pkt)

        except json.JSONDecodeError:
            logger.debug(f"Invalid JSON payload on topic {message.topic}")
        except Exception as e:
            logger.error(f"Error parsing MQTT packet on {message.topic}: {e}")

    async def publish_alert(self, alert: Dict[str, Any]):
        """Publishes alert event to MQTT broker topic."""
        if not self.client or not self.is_connected:
            return
        try:
            topic = f"niriksha/poles/{alert.get('pole_id', 1)}/alerts"
            payload = json.dumps(alert)
            await self.client.publish(topic, payload=payload, qos=1)
        except Exception as e:
            logger.warning(f"Failed to publish alert to MQTT: {e}")

    def stop(self):
        """Terminates MQTT loop gracefully."""
        self.is_running = False
        self.is_connected = False
        self.client = None
        if self._session_task and not self._session_task.done():
            self._session_task.cancel()
