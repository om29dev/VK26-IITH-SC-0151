"""
Addresses for placed nodes, resolved from their coordinates. With an API key
BigDataCloud is used (locality, city); without one, a
Nominatim-compatible geocoder (street level). Answers are cached, so a position
is asked about once. Public Nominatim allows one request a second.

BigDataCloud's keyless endpoint is not used: its terms limit it to the calling
device's own current location.
"""
import asyncio
import logging
import time
from typing import Any, Dict, Iterable, Optional, Tuple

import httpx

from app.db.addresses_repo import load_addresses, save_address

logger = logging.getLogger("nodes.geocoder")
# httpx logs every request URL at INFO, which would print the API key
logging.getLogger("httpx").setLevel(logging.WARNING)

Position = Tuple[float, float]

RETRY_AFTER_SEC = 600.0
BIGDATACLOUD_URL = "https://api-bdc.net/data/reverse-geocode"
BIGDATACLOUD = "bigdatacloud"
NOMINATIM = "nominatim"


def position_key(lat: float, lng: float) -> Position:
    # Five decimals is about a metre
    return round(lat, 5), round(lng, 5)


def short_address(payload: Dict[str, Any]) -> Optional[str]:
    """Street, area, town and postcode: enough to send someone to the pole."""
    parts = payload.get("address") or {}
    picked = []
    for keys in (("amenity", "building"), ("road", "pedestrian", "footway"),
                 ("neighbourhood", "suburb", "quarter"), ("city", "town", "village"), ("postcode",)):
        value = next((parts[k] for k in keys if parts.get(k)), None)
        if value and value not in picked:
            picked.append(value)
    return ", ".join(picked) or payload.get("display_name") or None


def area_address(payload: Dict[str, Any]) -> Optional[str]:
    """Locality and city: BigDataCloud has no street field."""
    parts = [payload.get(k) for k in ("locality", "city")]
    return ", ".join(dict.fromkeys(p for p in parts if p)) or None


class AddressBook:
    def __init__(self, url: str, api_key: str = "", interval_sec: float = 1.1,
                 transport: Optional[httpx.AsyncBaseTransport] = None):
        self.source = BIGDATACLOUD if api_key else NOMINATIM
        self.url = BIGDATACLOUD_URL if api_key else url
        self._api_key = api_key
        self.interval_sec = interval_sec
        self._transport = transport
        self._known: Dict[Position, str] = {}
        self._failed: Dict[Position, float] = {}
        self._loaded = False
        self._task: Optional[asyncio.Task] = None

    async def lookup(self, nodes: Iterable[Any]) -> Dict[str, Any]:
        """Addresses known now, keyed by node uid. The rest are fetched in the background."""
        await self._load()
        placed = {n.uid: position_key(n.lat, n.lng) for n in nodes if n.lat is not None and n.lng is not None}
        now = time.monotonic()
        missing = list(dict.fromkeys(
            p for p in placed.values()
            if p not in self._known and now - self._failed.get(p, -RETRY_AFTER_SEC) >= RETRY_AFTER_SEC
        ))
        if not self.url:
            missing = []
        if missing and (self._task is None or self._task.done()):
            self._task = asyncio.create_task(self._resolve(missing))
        return {
            "addresses": {str(uid): self._known[p] for uid, p in placed.items() if p in self._known},
            "pending": len(missing),
        }

    async def close(self):
        if self._task and not self._task.done():
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)

    async def _load(self):
        if self._loaded:
            return
        try:
            self._known.update(await load_addresses(self.source))
            self._loaded = True
        except Exception as exc:
            logger.warning(f"Address cache not readable yet: {exc}")

    async def _resolve(self, positions):
        headers = {"User-Agent": "pole-monitor/1.0"}
        async with httpx.AsyncClient(timeout=10.0, headers=headers, transport=self._transport) as client:
            for index, position in enumerate(positions):
                if index:
                    await asyncio.sleep(self.interval_sec)
                try:
                    address = await self._ask(client, position)
                except (httpx.HTTPError, ValueError) as exc:
                    # The exception text holds the request URL, and with it the API key
                    status = getattr(getattr(exc, "response", None), "status_code", None)
                    logger.warning(f"Reverse geocoding failed: {status or type(exc).__name__}")
                    address = None
                if not address:
                    self._failed[position] = time.monotonic()
                    continue
                self._known[position] = address
                try:
                    await save_address(position, address, self.source)
                except Exception as exc:
                    logger.warning(f"Could not cache an address: {exc}")

    async def _ask(self, client: httpx.AsyncClient, position: Position) -> Optional[str]:
        if self.source == BIGDATACLOUD:
            params = {"latitude": position[0], "longitude": position[1], "localityLanguage": "en", "key": self._api_key}
            parse = area_address
        else:
            params = {"format": "jsonv2", "lat": position[0], "lon": position[1], "zoom": 18}
            parse = short_address
        response = await client.get(self.url, params=params)
        response.raise_for_status()
        return parse(response.json())
