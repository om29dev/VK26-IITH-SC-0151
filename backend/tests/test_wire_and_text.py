import json
from pathlib import Path

from app.core.text import plain_text
from app.core.wire import SENSOR_FIELDS, hazard_status, iso_utc, to_wire
from app.nodes import node_registry

# The frontend parses this same file, so the two sides cannot drift apart
FIXTURE = Path(__file__).resolve().parents[2] / "shared" / "telemetry.example.json"

PACKET = {
    "pole_id": 1, "seq": 202, "timestamp": 1797176461.408, "source": "SERIAL:COM3",
    "water_depth": 4.5, "voltage": 0.0, "is_upright": True, "anomaly_score": 0.307, "is_ml_anomaly": False,
}


def test_the_shared_example_is_what_the_backend_sends():
    assert to_wire(PACKET, node_registry) == json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_a_missing_reading_is_never_zero():
    document = to_wire({"pole_id": 3, "timestamp": 0})
    assert set(document["sensors"]) == {"tilted", *SENSOR_FIELDS}
    for reading in document["sensors"].values():
        assert reading["value"] is None and reading["status"] == "NOT_CONNECTED"


def test_tilt_switch_and_battery_fields_are_wired():
    switch = to_wire({"pole_id": 1, "is_upright": False, "battery_pct": 85, "battery_v": 4.05, "timestamp": 0})["sensors"]
    assert switch["tilted"]["value"] is True
    assert switch["battery_pct"]["value"] == 85
    assert switch["battery_v"]["value"] == 4.05


def test_status_and_unknown_nodes():
    assert hazard_status({"voltage": 6.0}) == "CRITICAL"
    assert hazard_status({"is_upright": False}) == "CRITICAL"
    assert hazard_status({"is_ml_anomaly": True}) == "WARNING"
    assert hazard_status({"voltage": 5.0}) == "NORMAL"
    assert hazard_status({"temperature": 61.0}) == "CRITICAL"
    assert hazard_status({"fire_combustion_index": 75.0}) == "CRITICAL"
    assert hazard_status({"temperature": 46.0}) == "WARNING"
    document = to_wire({"pole_id": 77, "timestamp": 0, "flood_forecast": {"status": "WARMING_UP"}})
    assert document["node"]["id"] == 77 and document["forecast"] == {"status": "WARMING_UP"}
    assert iso_utc(0) == "1970-01-01T00:00:00.000Z"


def test_environmental_and_imu_values_are_in_the_shared_wire():
    document = to_wire({
        "pole_id": 1,
        "timestamp": 0,
        "temperature": 32.5,
        "humidity": 64.0,
        "mq2": 18.0,
        "tilt_angle": 16.0,
        "fire_combustion_index": 35.0,
    })
    assert document["sensors"]["temperature"]["value"] == 32.5
    assert document["sensors"]["humidity"]["value"] == 64.0
    assert document["sensors"]["mq2"]["value"] == 18.0
    assert document["sensors"]["tilt_angle"]["value"] == 16.0
    assert document["analysis"]["fire_combustion_index"] == 35.0


def test_generated_text_is_reduced_to_plain_punctuation():
    written = "Water \u2014 rising \u2013 fast \u2192 act \u2022 now \u00b7 5 \u2265 4 \u2264 6 \U0001f6a8"
    assert plain_text(written) == "Water, rising - fast to act - now , 5 >= 4 <= 6 "
    assert plain_text("Tilt 12\u00b0 at 4.5 cm.") == "Tilt 12\u00b0 at 4.5 cm."
