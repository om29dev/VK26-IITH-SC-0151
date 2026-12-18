from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from typing import Optional

from app.connection_manager import ws_manager
from app.core.config import DEFAULT_MQTT_TOPIC


class MqttConfigRequest(BaseModel):
    host: str
    port: int = Field(1883, ge=1, le=65535)
    topic: str = DEFAULT_MQTT_TOPIC
    username: Optional[str] = None
    # Left out keeps the saved password; an empty string removes it
    password: Optional[str] = None


def create_mqtt_router(mqtt_mgr):
    router = APIRouter(prefix="/api/mqtt", tags=["mqtt"])

    @router.get("")
    async def get_mqtt_status():
        """Returns the active operational status of the MQTT broker client."""
        return mqtt_mgr.get_status()

    @router.post("/config")
    async def configure_mqtt(config: MqttConfigRequest):
        """Updates the broker settings, keeps them for the next start and reconnects."""
        host, topic = config.host.strip(), config.topic.strip()
        if not host or not topic:
            raise HTTPException(status_code=400, detail="Broker host and topic cannot be blank.")
        mqtt_mgr.host = host
        mqtt_mgr.port = config.port
        mqtt_mgr.topic = topic
        mqtt_mgr.username = (config.username or "").strip() or None
        if config.password is not None:
            mqtt_mgr.password = config.password or None
        mqtt_mgr.is_enabled = True
        persisted = mqtt_mgr.save_config()
        mqtt_mgr.trigger_reconnect()
        await ws_manager.broadcast({
            "type": "MQTT_CHANGED",
            "host": mqtt_mgr.host,
            "port": mqtt_mgr.port,
            "topic": mqtt_mgr.topic,
            "enabled": mqtt_mgr.is_enabled,
            "connected": mqtt_mgr.is_connected,
        })
        return {
            "status": "success",
            "message": f"MQTT target set to {host}:{config.port}",
            "persisted": persisted,
        }

    return router
