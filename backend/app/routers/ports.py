from fastapi import APIRouter, HTTPException
from pydantic import AliasChoices, BaseModel, Field
from typing import Optional

from app.connection_manager import ws_manager

# Rates the ESP32 gateways and common USB-UART bridges run at
SUPPORTED_BAUD_RATES = (9600, 19200, 38400, 57600, 74880, 115200, 230400, 460800, 921600)


class PortConfigRequest(BaseModel):
    port: Optional[str] = None
    baud_rate: int = Field(115200, validation_alias=AliasChoices("baud_rate", "baudrate"))


def create_ports_router(serial_mgr):
    router = APIRouter(prefix="/api/ports", tags=["ports"])

    @router.get("")
    async def get_ports():
        return {
            "ports": serial_mgr.list_available_ports(),
            "current_port": serial_mgr.port,
            "baud_rate": serial_mgr.baudrate,
            "baudrate": serial_mgr.baudrate,
            "supported_baud_rates": list(SUPPORTED_BAUD_RATES),
            "is_connected": serial_mgr.is_connected,
            "last_error": serial_mgr.last_error
        }

    @router.post("/config")
    async def configure_port(config: PortConfigRequest):
        if config.baud_rate not in SUPPORTED_BAUD_RATES:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported baud rate {config.baud_rate}. Use one of: "
                       f"{', '.join(str(b) for b in SUPPORTED_BAUD_RATES)}.",
            )
        serial_mgr.set_port(port=config.port, baudrate=config.baud_rate)
        persisted = serial_mgr.save_config()
        await ws_manager.broadcast({
            "type": "PORTS_CHANGED",
            "current_port": serial_mgr.port,
            "baudrate": serial_mgr.baudrate,
        })
        return {
            "status": "success",
            "configured_port": config.port,
            "baud_rate": config.baud_rate,
            "baudrate": config.baud_rate,
            "persisted": persisted,
        }

    return router
