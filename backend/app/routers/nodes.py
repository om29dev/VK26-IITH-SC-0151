from typing import Awaitable, Callable, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.nodes import LayoutError, NodeRegistry
from app.nodes.geocoder import AddressBook


class NodeFields(BaseModel):
    number: Optional[int] = None
    name: Optional[str] = Field(None, max_length=80)
    network: Optional[int] = None
    role: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    radius: Optional[float] = None
    sensors: Optional[List[str]] = None
    hardware_id: Optional[str] = Field(None, max_length=40)


class AddDevicesRequest(BaseModel):
    count: int
    network: Optional[int] = None


class AssignRequest(BaseModel):
    detected_uid: int


class NetworkFields(BaseModel):
    name: Optional[str] = Field(None, max_length=80)
    serial_port: Optional[str] = Field(None, max_length=80)


class LayoutDocument(BaseModel):
    nodes: List[dict]
    networks: List[dict] = []


# Fields a client may clear by sending null
_NULLABLE = {"lat", "lng", "hardware_id"}


def create_nodes_router(registry: NodeRegistry, on_change: Callable[[], Awaitable[None]], addresses: AddressBook):
    router = APIRouter(prefix="/api", tags=["nodes"])

    async def apply(change):
        try:
            change()
        except (LayoutError, KeyError, TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        await on_change()
        return registry.as_dict()

    @router.get("/nodes")
    async def list_nodes():
        return registry.as_dict()

    @router.get("/nodes/addresses")
    async def node_addresses():
        return await addresses.lookup(registry.nodes())

    @router.post("/nodes")
    async def create_node(fields: NodeFields):
        return await apply(lambda: registry.create(**fields.model_dump(exclude_none=True)))

    @router.patch("/nodes/{uid}")
    async def update_node(uid: int, fields: NodeFields):
        changes = {
            k: v for k, v in fields.model_dump(exclude_unset=True).items() if v is not None or k in _NULLABLE
        }
        return await apply(lambda: registry.update(uid, **changes))

    @router.post("/nodes/{uid}/assign-device")
    async def assign_device(uid: int, req: AssignRequest):
        return await apply(lambda: registry.assign_device(req.detected_uid, uid))

    @router.delete("/nodes/{uid}")
    async def delete_node(uid: int):
        return await apply(lambda: registry.delete(uid))

    @router.post("/nodes/add")
    async def add_devices(req: AddDevicesRequest):
        return await apply(lambda: registry.add_devices(req.count, req.network))

    @router.put("/nodes/layout")
    async def import_layout(document: LayoutDocument):
        return await apply(lambda: registry.import_layout(document.model_dump()))

    @router.patch("/networks/{number}")
    async def update_network(number: int, fields: NetworkFields):
        return await apply(lambda: registry.update_network(number, fields.name, fields.serial_port))

    return router
