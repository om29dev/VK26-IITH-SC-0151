from .ports import create_ports_router
from .mqtt import create_mqtt_router
from .stream import create_stream_router
from .telemetry import create_telemetry_router
from .websockets import create_ws_router
from .alerts import create_alerts_router
from .ai_assistant import create_ai_assistant_router
from .forecast import create_forecast_router
from .nodes import create_nodes_router
from .users import create_users_router
from .call_contacts import create_call_contacts_router

__all__ = [
    "create_ports_router",
    "create_mqtt_router",
    "create_stream_router",
    "create_telemetry_router",
    "create_ws_router",
    "create_alerts_router",
    "create_ai_assistant_router",
    "create_forecast_router",
    "create_nodes_router",
    "create_users_router",
    "create_call_contacts_router",
]
