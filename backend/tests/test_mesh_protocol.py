from app.protocols.normalizer import apply_capabilities, normalize_mesh_packet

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


def test_environmental_and_gas_fields_are_not_carried():
    raw = {"pole_id": 3, "temperature": 27.0, "humidity": 55.0, "co_raw": 2048, "air_quality_raw": 1024}
    packet = normalize_mesh_packet(raw, source="SERIAL:COM3")
    for removed in ("temperature", "humidity", "co_raw", "air_quality_raw", "mq7", "mq135", "current_a", "power", "tilt_angle"):
        assert removed not in packet
