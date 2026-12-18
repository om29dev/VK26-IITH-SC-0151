"""One serial reader per network that has its own gateway plugged into this host."""
import asyncio
import logging
from typing import Awaitable, Callable, Dict, Any, List, Tuple

from .serial_manager import SerialManager

logger = logging.getLogger("protocols.serial_pool")


class SerialGatewayPool:
    def __init__(self, primary: SerialManager, callback: Callable[[Dict[str, Any]], Awaitable[None]],
                 factory=SerialManager):
        self.primary = primary
        self.callback = callback
        self.factory = factory
        self._readers: Dict[int, Tuple[SerialManager, asyncio.Task]] = {}

    def sync(self, networks: List[Any]):
        """Starts and stops readers so they match the ports assigned in the layout."""
        wanted = {n.number: n.serial_port for n in networks if n.serial_port}
        # Auto-discovery must not grab a port that belongs to a network
        self.primary.reserved_ports = set(wanted.values())
        if self.primary.port in self.primary.reserved_ports:
            network = next(num for num, port in wanted.items() if port == self.primary.port)
            self.primary.network = network
            wanted.pop(network)
        else:
            self.primary.network = None

        for network, (reader, task) in list(self._readers.items()):
            if wanted.get(network) != reader.port:
                reader.stop()
                task.cancel()
                del self._readers[network]

        for network, port in wanted.items():
            if network not in self._readers:
                reader = self.factory(port=port, baudrate=self.primary.baudrate, broadcast_callback=self.callback)
                reader.network = network
                self._readers[network] = (reader, asyncio.create_task(reader.run_loop()))
                logger.info(f"Reading network {network} gateway on {port}.")

    def status(self) -> List[Dict[str, Any]]:
        return [
            {"network": network, "port": reader.port, "is_connected": reader.is_connected,
             "last_error": reader.last_error}
            for network, (reader, _) in sorted(self._readers.items())
        ]

    @property
    def any_connected(self) -> bool:
        return self.primary.is_connected or any(r.is_connected for r, _ in self._readers.values())

    def stop(self) -> List[asyncio.Task]:
        """Stops every reader. Returns their tasks so shutdown can wait for them to end."""
        tasks = []
        for reader, task in self._readers.values():
            reader.stop()
            task.cancel()
            tasks.append(task)
        self._readers.clear()
        return tasks
