from app.protocols.normalizer import apply_capabilities, normalize_mesh_packet
from app.nodes import Node, NodeRegistry
from tests.support.fake_mesh import FakeMesh

POLE1_PACKET = {
    "type": "telemetry",
    "pole_id": 1,
    "node_id": 1001,
    "water_depth": 32.5,
    "distance": 37.5,
    "rise_rate": 1.2,
    "us_quality": 95,
    "is_upright": True,
    "voltage": 1.2,
    "spikes_rejected": 2,
    "battery_v": 4.05,
    "battery_pct": 88,
}


def test_pole1_fields_are_normalized():
    packet = normalize_mesh_packet(POLE1_PACKET, source="SERIAL:COM3", seq=42)
    apply_capabilities(packet, ["water_depth", "voltage", "tilt_switch", "battery"])

    assert packet["seq"] == 42
    assert packet["mesh_node_id"] == 1001
    assert packet["water_depth"] == 32.5
    assert packet["distance"] == 37.5
    assert packet["rise_rate"] == 1.2
    assert packet["us_quality"] == 95
    assert packet["voltage"] == 1.2
    assert packet["spikes_rejected"] == 2
    assert packet["battery_v"] == 4.05
    assert packet["battery_pct"] == 88


def test_a_real_reading_is_kept_even_if_the_sensor_box_is_not_ticked():
    packet = normalize_mesh_packet({"voltage": 230.0, "water_depth": 12.0}, source="SERIAL:COM3")
    apply_capabilities(packet, [])
    assert packet["voltage"] == 230.0 and packet["water_depth"] == 12.0


def test_zero_from_an_unfitted_sensor_reads_as_not_connected():
    packet = normalize_mesh_packet({"voltage": 0.0, "water_depth": 0.0, "is_upright": True}, source="SERIAL:COM3")
    apply_capabilities(packet, [])
    assert packet["voltage"] is None and packet["water_depth"] is None and packet["is_upright"] is None


def test_gateway_status_packet_is_normalized():
    raw = {"type": "status", "gateway_id": 9999, "uptime_s": 120, "mesh_nodes": 2, "all_online": True}
    packet = normalize_mesh_packet(raw, source="SERIAL:COM3")
    assert packet["packet_type"] == "status"
    assert packet["gateway_id"] == 9999
    assert packet["mesh_node_id"] == 9999
    assert packet["uptime_s"] == 120
    assert packet["mesh_nodes"] == 2


def test_environmental_gas_electrical_and_imu_fields_are_normalized():
    raw = {
        "pole_id": 3,
        "temperature": 27.0,
        "humidity": 55.0,
        "mq2": 18.0,
        "mq7": 12.4,
        "mq135": 35.2,
        "mq136": 4.1,
        "current": 4.2,
        "power": 965.8,
        "energy": 14.28,
        "frequency": 50.0,
        "pf": 0.98,
        "is_upright": False,
        "accel_x": 0.0,
        "accel_y": 0.0,
        "accel_z": 1.0,
    }
    packet = normalize_mesh_packet(raw, source="SERIAL:COM3")
    assert packet["temperature"] == 27.0
    assert packet["humidity"] == 55.0
    assert packet["mq2"] == 18.0
    assert packet["mq7"] == 12.4
    assert packet["mq135"] == 35.2
    assert packet["mq136"] == 4.1
    assert packet["current_a"] == 4.2
    assert packet["power"] == 965.8
    assert packet["energy"] == 14.28
    assert packet["frequency"] == 50.0
    assert packet["pf"] == 0.98
    assert packet["tilt_angle"] == 0.0
    assert packet["is_upright"] is False


def test_unfitted_sensor_zero_stubs_are_not_reported_as_measurements():
    packet = normalize_mesh_packet(
        {"temperature": 0, "humidity": 0, "mq2": 0, "mq7": 0, "tilt_angle": 0},
        source="SERIAL:COM3",
    )
    apply_capabilities(packet, [])
    assert packet["temperature"] is None
    assert packet["humidity"] is None
    assert packet["mq2"] is None
    assert packet["mq7"] is None
    assert packet["tilt_angle"] is None


def test_pole_down_scenario_targets_imu_only_nodes():
    node = Node(uid=7, number=7, name="IMU relay", sensors=["imu"])
    registry = NodeRegistry()
    registry.load([node], [])
    mesh = FakeMesh(registry)
    mesh.scenario = "pole_down"

    packet = mesh.packet(node)

    assert packet["accel_z"] < 8.0


def test_showcase_scenario_populates_every_sensor_telemetry_card():
    sensors = [
        "water_depth", "voltage", "tilt_switch", "battery", "dht11", "mq2",
        "mq7", "mq135", "mq136", "pzem", "imu",
    ]
    node = Node(uid=7, number=7, name="Showcase relay", sensors=sensors)
    registry = NodeRegistry()
    registry.load([node], [])
    mesh = FakeMesh(registry)
    mesh.scenario = "showcase"

    packet = normalize_mesh_packet(mesh.packet(node), source="SERIAL:fake")
    apply_capabilities(packet, sensors)

    card_fields = (
        "water_depth", "distance", "rise_rate", "us_quality", "voltage",
        "temperature", "humidity", "mq2", "mq7", "mq135", "mq136",
        "tilt_angle", "current_a", "power", "energy", "frequency", "pf",
        "is_upright", "spikes_rejected", "battery_pct", "battery_v", "uptime_s",
    )
    assert all(packet[field] is not None for field in card_fields)
