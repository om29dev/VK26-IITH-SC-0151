"""Serial, MQTT, the gateway pool and stream selection, with fake hardware."""
import asyncio
import json
from types import SimpleNamespace

import aiomqtt
import pytest
import serial

from app.nodes.registry import Network
from app.protocols import mqtt_manager, serial_manager
from app.protocols.mqtt_manager import MqttManager
from app.protocols.normalizer import apply_capabilities, normalize_mesh_packet
from app.protocols.serial_manager import SerialManager
from app.protocols.serial_pool import SerialGatewayPool
from app.protocols.stream_source import StreamSelector, stream_of

real_sleep = asyncio.sleep


async def no_wait(_seconds):
    await real_sleep(0)


def port(device, hwid="USB VID:PID=10C4", description="CP210x"):
    return {"device": device, "hwid": hwid, "description": description}


def ports(monkeypatch, *found):
    monkeypatch.setattr(SerialManager, "list_available_ports", staticmethod(lambda: list(found)))


async def until(condition, tries=400):
    for _ in range(tries):
        if condition():
            return
        await real_sleep(0.005)
    raise AssertionError("condition never became true")


class FakeSerial:
    """Hands out the scripted lines, then raises whatever ends the script."""

    script: list = []

    def __init__(self, **_kwargs):
        self.is_open = True
        self.lines = list(FakeSerial.script)

    def reset_input_buffer(self):
        pass

    def readline(self):
        if not self.lines:
            return b""
        line = self.lines.pop(0)
        if isinstance(line, Exception):
            raise line
        return line

    def close(self):
        self.is_open = False


def test_auto_selection_prefers_usb_and_skips_bluetooth(monkeypatch):
    ports(monkeypatch, port("COM1", hwid="BTHENUM"), port("COM2", hwid="ACPI"), port("COM3"))
    assert SerialManager().port == "COM3"
    ports(monkeypatch, port("COM2", hwid="ACPI"))
    assert SerialManager().port == "COM2"
    ports(monkeypatch, port("COM1", description="Bluetooth link"))
    assert SerialManager().port is None


def test_port_listing_reads_the_host(monkeypatch):
    monkeypatch.undo()
    found = SimpleNamespace(device="COM4", description="d", hwid="h")
    monkeypatch.setattr(serial_manager.serial.tools.list_ports, "comports", lambda: [found])
    assert SerialManager.list_available_ports() == [{"device": "COM4", "description": "d", "hwid": "h"}]


def test_serial_reads_json_lines_and_survives_noise_and_unplugging(monkeypatch):
    FakeSerial.script = [
        b"boot message\n", b"MESH_JSON: {\"pole_id\": 1, \"water_depth\": 3}\n", b"{broken}\n",
        b"log {\"pole_id\": 2} end\n", b"", serial.SerialException("unplugged"),
    ]
    monkeypatch.setattr(serial_manager.serial, "Serial", FakeSerial)
    monkeypatch.setattr(serial_manager.asyncio, "sleep", no_wait)
    received = []

    async def keep(packet):
        received.append(packet)

    async def body():
        manager = SerialManager(port="COM3", broadcast_callback=keep)
        manager.network = 2
        task = asyncio.create_task(manager.run_loop())
        await until(lambda: len(received) >= 4)
        manager.stop()
        await task
        return manager

    manager = asyncio.run(body())
    first = received[0]
    assert first["water_depth"] == 3 and first["source"] == "SERIAL:COM3" and first["network"] == 2
    assert [p["pole_id"] for p in received[:4]] == [1, 2, 1, 2], "the port is reopened after the fault"
    assert not manager.is_connected and manager.port == "COM3"


def test_serial_waits_for_a_port_and_forgets_a_discovered_one_that_fails(monkeypatch):
    attempts = []

    def refuse(**kwargs):
        attempts.append(kwargs["port"])
        raise PermissionError("busy")

    monkeypatch.setattr(serial_manager.serial, "Serial", refuse)
    monkeypatch.setattr(serial_manager.asyncio, "sleep", no_wait)

    async def body():
        ports(monkeypatch)
        manager = SerialManager()
        task = asyncio.create_task(manager.run_loop())
        await until(lambda: manager.last_error == "No USB serial port available")
        ports(monkeypatch, port("COM5"))
        await until(lambda: len(attempts) >= 2)
        manager.stop()
        await task

    asyncio.run(body())
    assert attempts[:2] == ["COM5", "COM5"]


def test_an_unexpected_error_does_not_end_the_serial_loop(monkeypatch):
    FakeSerial.script = [b"{\"pole_id\": 1}\n"]
    monkeypatch.setattr(serial_manager.serial, "Serial", FakeSerial)
    monkeypatch.setattr(serial_manager.asyncio, "sleep", no_wait)
    calls = []

    async def explode(packet):
        calls.append(packet)
        raise RuntimeError("consumer bug")

    async def body():
        manager = SerialManager(port="COM3", broadcast_callback=explode)
        task = asyncio.create_task(manager.run_loop())
        await until(lambda: calls)
        manager.set_port("COM4", 9600)
        await until(lambda: manager.is_connected and manager.baudrate == 9600)
        manager.stop()
        await task

    asyncio.run(body())


class FakeReader:
    def __init__(self, port=None, baudrate=115200, broadcast_callback=None):
        self.port = port
        self.baudrate = baudrate
        self.network = None
        self.is_connected = False
        self.last_error = ""
        self.stopped = False
        self.reserved_ports = set()

    async def run_loop(self):
        await asyncio.sleep(3600)

    def stop(self):
        self.stopped = True


def test_the_pool_runs_one_reader_per_network_port():
    async def body():
        primary = FakeReader("COM1", baudrate=57600)
        pool = SerialGatewayPool(primary, None, factory=FakeReader)
        pool.sync([Network(1, "a"), Network(2, "b", "COM2"), Network(3, "c", "COM3")])
        first = pool.status()
        readers = [reader for reader, _ in pool._readers.values()]
        # Every gateway on this host runs at the baud rate chosen in Settings
        assert {r.baudrate for r in readers} == {57600}
        assert not pool.any_connected
        readers[0].is_connected = True
        assert pool.any_connected

        pool.sync([Network(1, "a", "COM1"), Network(2, "b", "COM4")])
        assert primary.network == 1 and primary.reserved_ports == {"COM1", "COM4"}
        second = pool.status()
        pool.stop()
        return first, second, readers

    first, second, readers = asyncio.run(body())
    assert [(r["network"], r["port"]) for r in first] == [(2, "COM2"), (3, "COM3")]
    assert [(r["network"], r["port"]) for r in second] == [(2, "COM4")]
    assert all(r.stopped for r in readers)


def message(topic, payload):
    return SimpleNamespace(topic=topic, payload=payload if isinstance(payload, bytes) else json.dumps(payload).encode())


def test_mqtt_messages_are_normalised_and_bad_ones_ignored():
    received = []

    async def keep(packet):
        received.append(packet)

    async def body():
        manager = MqttManager(broadcast_callback=keep)
        await manager._process_message(message("niriksha/poles/7/telemetry", {"water_depth": 2}))
        for bad in (b"", b"not json", b"[1]", json.dumps({"timestamp": "soon"}).encode()):
            await manager._process_message(message("telemetry/x", bad))

    asyncio.run(body())
    assert len(received) == 1
    assert received[0]["pole_id"] == 7 and received[0]["source"] == "MQTT:niriksha/poles/7/telemetry"


class FakeClient:
    instances: list = []
    fail: list = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.subscribed, self.published = [], []
        FakeClient.instances.append(self)

    async def __aenter__(self):
        if FakeClient.fail:
            raise FakeClient.fail.pop(0)
        return self

    async def __aexit__(self, *_):
        return False

    async def subscribe(self, topic):
        self.subscribed.append(topic)

    async def publish(self, topic, payload, qos):
        if topic.endswith("/13/alerts"):
            raise aiomqtt.MqttError("refused")
        self.published.append(topic)

    @property
    async def messages(self):
        yield message("niriksha/poles/1/telemetry", {"voltage": 0})
        # The test patches asyncio.sleep globally, so block on the real one: the
        # session must stay open until trigger_reconnect() cancels it.
        await real_sleep(3600)


def test_mqtt_reconnects_publishes_and_stops(monkeypatch):
    FakeClient.instances, FakeClient.fail = [], [aiomqtt.MqttError("down"), RuntimeError("odd")]
    monkeypatch.setattr(mqtt_manager.aiomqtt, "Client", FakeClient)
    monkeypatch.setattr(mqtt_manager.asyncio, "sleep", no_wait)
    received = []

    async def keep(packet):
        received.append(packet)

    async def body():
        manager = MqttManager(broadcast_callback=keep)
        await manager.publish_alert({"pole_id": 1})
        manager.is_enabled = True
        task = asyncio.create_task(manager.run_loop())
        await until(lambda: received)
        assert manager.get_status()["connected"]
        await manager.publish_alert({"pole_id": 4})
        await manager.publish_alert({"pole_id": 13})
        manager.trigger_reconnect()
        await until(lambda: len(received) == 2)
        manager.stop()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    asyncio.run(body())
    assert FakeClient.instances[2].published == ["niriksha/poles/4/alerts"]
    assert "telemetry/#" in FakeClient.instances[2].subscribed


def test_mqtt_loop_cancel_is_not_mistaken_for_reconnect(monkeypatch):
    FakeClient.instances, FakeClient.fail = [], []
    monkeypatch.setattr(mqtt_manager.aiomqtt, "Client", FakeClient)
    received = []

    async def keep(packet):
        received.append(packet)

    async def body():
        manager = MqttManager(broadcast_callback=keep)
        manager.is_enabled = True
        task = asyncio.create_task(manager.run_loop())
        await until(lambda: received)
        task.cancel()  # no stop(): an outside cancel alone has to end the loop
        await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), timeout=2)
        assert task.cancelled()
        assert len(FakeClient.instances) == 1

    asyncio.run(asyncio.wait_for(body(), timeout=5))


def test_mqtt_disabled_does_nothing():
    manager = MqttManager()
    manager.is_enabled = False
    asyncio.run(manager.run_loop())
    assert not manager.is_running


def test_stream_choice_is_saved_and_falls_back_safely(tmp_path, monkeypatch):
    path = tmp_path / "s.json"
    selector = StreamSelector(path)
    assert selector.active == "serial"
    selector.select("mqtt")
    assert StreamSelector(path).active == "mqtt"
    with pytest.raises(ValueError):
        selector.select("radio")
    path.write_text("[]", encoding="utf-8")
    monkeypatch.setenv("STREAM_SOURCE", "nonsense")
    assert StreamSelector(path).active == "serial"
    StreamSelector(tmp_path).select("mqtt")
    assert stream_of("SERIAL:COM1") == "serial" and stream_of(None) is None


def test_normalising_keeps_missing_readings_missing():
    packet = normalize_mesh_packet({"pole_id": "2", "battery_v": 3.9, "battery_pct": 65}, "SERIAL:x", seq=9)
    assert packet["pole_id"] == 2 and packet["battery_v"] == 3.9 and packet["battery_pct"] == 65
    assert packet["water_depth"] is None and packet["seq"] == 9


def test_zeros_from_hardware_a_node_lacks_become_not_connected():
    zeros = {"water_depth": 0, "voltage": 0, "battery_v": 0, "battery_pct": 0, "is_upright": True}
    cleared = apply_capabilities(dict(zeros), [])
    assert all(cleared[k] is None for k in zeros)
    assert apply_capabilities(dict(zeros), None) == zeros
    live = apply_capabilities({"voltage": 230, "battery_v": 4.1}, [])
    assert live["voltage"] == 230 and live["battery_v"] == 4.1
