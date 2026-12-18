import json
import asyncio
import logging
from typing import Callable, Optional, List, Dict, Any
import serial
import serial.tools.list_ports
from app.core.config import settings
from app.core.runtime_settings import runtime_settings
from app.protocols.normalizer import normalize_mesh_packet

logger = logging.getLogger("protocols.serial")


class SerialManager:
    """Manages physical COM port ingestion with auto-reconnection and fault tolerance."""

    def __init__(
        self,
        port: Optional[str] = None,
        baudrate: Optional[int] = None,
        broadcast_callback: Optional[Callable[[Dict[str, Any]], Any]] = None
    ):
        configured_port = port or settings.SERIAL_PORT
        self.port = configured_port
        self._explicit_port = bool(configured_port)
        self.baudrate = baudrate or settings.SERIAL_BAUD
        self.broadcast_callback = broadcast_callback
        self.is_running = False
        self.is_connected = False
        self.serial_inst: Optional[serial.Serial] = None
        self.seq = 1
        self.last_error = ""
        # Network this reader serves, and ports other readers own
        self.network: Optional[int] = None
        self.reserved_ports: set = set()

        # Auto-discover non-Bluetooth COM port if not specified
        if not self.port:
            selected = self._select_preferred_port()
            if selected:
                self.port = selected
                logger.info(f"Auto-selected COM port: {self.port}")

    @staticmethod
    def list_available_ports() -> List[Dict[str, str]]:
        """Enumerates physical COM ports available on the host."""
        ports = serial.tools.list_ports.comports()
        return [{"device": p.device, "description": p.description, "hwid": p.hwid} for p in ports]

    def _select_preferred_port(self) -> Optional[str]:
        """Selects a non-Bluetooth serial port for auto-discovery, preferring USB UART devices."""
        reserved = getattr(self, "reserved_ports", set())
        available = [p for p in self.list_available_ports() if p["device"] not in reserved]
        non_bt = [
            p for p in available
            if "BTHENUM" not in p.get("hwid", "").upper()
            and "BLUETOOTH" not in p.get("description", "").upper()
        ]
        if not non_bt:
            return None
        usb = [p for p in non_bt if "VID:PID" in p.get("hwid", "").upper()]
        return (usb or non_bt)[0]["device"]

    def set_port(self, port: Optional[str], baudrate: int = 115200):
        """Updates connection parameters and re-triggers connection loop."""
        self.port = port
        self._explicit_port = bool(port)
        self.baudrate = baudrate
        self.seq = 1
        self.last_error = ""
        self._close_serial()
        logger.info(f"Serial port updated: port={port}, baud={baudrate}")

    def save_config(self) -> bool:
        """Persists serial port and baud rate for all users and restarts."""
        payload = {"port": self.port, "baudrate": self.baudrate}
        try:
            loop = asyncio.get_running_loop()
            from app.db.settings_repo import set_setting
            loop.create_task(set_setting("serial", payload))
        except RuntimeError:
            pass
        return runtime_settings.save("serial", payload)

    def _apply_saved_config(self, saved: Dict[str, Any]):
        if not saved:
            return
        changed = False
        port = saved.get("port")
        if isinstance(port, str) and port.strip():
            clean_port = port.strip()
            if clean_port != self.port:
                self.port = clean_port
                self._explicit_port = True
                changed = True
        baud = saved.get("baudrate")
        if isinstance(baud, int) and baud > 0 and baud != self.baudrate:
            self.baudrate = baud
            changed = True
        if changed:
            self._close_serial()

    def restore_config(self):
        """Restores serial settings saved on disk."""
        self._apply_saved_config(runtime_settings.load("serial"))

    async def restore_config_from_db(self):
        """Loads saved serial settings from PostgreSQL."""
        from app.db.settings_repo import get_setting
        saved = await get_setting("serial")
        if saved:
            self._apply_saved_config(saved)

    def _open_serial_sync(self) -> serial.Serial:
        ser = serial.Serial(port=self.port, baudrate=self.baudrate, timeout=1.0)
        ser.reset_input_buffer()
        return ser

    def _close_serial(self):
        if self.serial_inst:
            try:
                if self.serial_inst.is_open:
                    self.serial_inst.close()
            except Exception:
                pass
            self.serial_inst = None
        self.is_connected = False

    async def run_loop(self):
        """Main non-blocking read loop handling connection lifecycle."""
        self.is_running = True
        logger.info("Serial ingestion loop started.")
        reconnect_delay = 2.0

        while self.is_running:
            if not self.port:
                selected = self._select_preferred_port()
                if selected:
                    self.port = selected
                    logger.info(f"Discovered COM port: {self.port}")
                else:
                    self.is_connected = False
                    self.last_error = "No USB serial port available"
                    await asyncio.sleep(2.0)
                    continue

            try:
                loop = asyncio.get_running_loop()
                if not self.serial_inst or not self.serial_inst.is_open:
                    logger.info(f"Opening physical serial port: {self.port} @ {self.baudrate} baud...")
                    self.serial_inst = await loop.run_in_executor(None, self._open_serial_sync)
                    self.is_connected = True
                    self.last_error = ""
                    reconnect_delay = 2.0
                    logger.info(f"Successfully connected to serial device on {self.port}")

                raw_bytes = await loop.run_in_executor(None, self.serial_inst.readline)

                if raw_bytes:
                    raw_str = raw_bytes.decode("utf-8", errors="ignore").strip()
                    if raw_str:
                        json_str = self._extract_json(raw_str)
                        if json_str:
                            try:
                                data = json.loads(json_str)
                                if isinstance(data, dict):
                                    source = f"SERIAL:{self.port}"
                                    data["network"] = self.network
                                    pkt = normalize_mesh_packet(data, source=source, seq=self.seq)
                                    self.seq += 1
                                    if self.broadcast_callback:
                                        await self.broadcast_callback(pkt)
                            except json.JSONDecodeError:
                                logger.debug(f"JSON decode error for payload: {raw_str}")

                await asyncio.sleep(0.01)

            except (serial.SerialException, OSError, PermissionError) as se:
                self.is_connected = False
                self.last_error = str(se)
                failed_port = self.port
                logger.warning(
                    f"Serial port {failed_port} connection error: {se}. Reconnecting in {reconnect_delay:.0f}s..."
                )
                self._close_serial()
                if not self._explicit_port:
                    self.port = None
                await asyncio.sleep(reconnect_delay)
                reconnect_delay = min(reconnect_delay * 1.5, 10.0)
            except Exception as e:
                logger.error(f"Unexpected exception in serial loop: {e}")
                await asyncio.sleep(1.0)

    @staticmethod
    def _extract_json(raw_str: str) -> Optional[str]:
        if "MESH_JSON:" in raw_str:
            return raw_str.split("MESH_JSON:", 1)[1].strip()
        if "MESH_STATUS:" in raw_str:
            return raw_str.split("MESH_STATUS:", 1)[1].strip()
        if "{" in raw_str and "}" in raw_str:
            start = raw_str.find("{")
            end = raw_str.rfind("}") + 1
            return raw_str[start:end]
        return None

    def stop(self):
        """Stops the ingestion loop and closes the port."""
        self.is_running = False
        self.is_connected = False
        self._close_serial()
