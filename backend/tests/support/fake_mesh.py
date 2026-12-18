"""Readings like the boards send them, for tests that need a site with nothing plugged in."""
import math
import random
import time
from typing import Any, Dict, Optional

from app.nodes import Node, NodeRegistry

SCENARIOS = ("normal", "flood", "electrocution", "pole_down", "fire")


class FakeMesh:
    """Every node in the layout reports only the sensors it is fitted with."""

    def __init__(self, registry: NodeRegistry):
        self.registry = registry
        self.scenario = "normal"
        self.tick = 0

    def target(self, sensor: str) -> Optional[int]:
        """The node an emergency happens to: the first relay able to report it."""
        fitted = [n for n in self.registry.nodes() if sensor in n.sensors]
        chosen = [n for n in fitted if n.role == "relay"] or fitted
        return chosen[0].uid if chosen else None

    def packet(self, node: Node) -> Dict[str, Any]:
        uid, sensors = node.uid, node.sensors
        phase = self.tick * 0.25 + uid * 1.1
        packet: Dict[str, Any] = {"node_uid": uid, "pole_id": uid, "timestamp": time.time()}
        fallen = self.scenario == "pole_down" and uid in (self.target("tilt_switch"), self.target("imu"))
        fire_emergency = self.scenario == "fire" and uid == self.target("dht11")

        if "imu" in sensors:
            lean = 9.81 * math.sin(math.radians(42)) if fallen else 0.0
            packet.update(
                accel_x=round(lean + random.uniform(-0.03, 0.03), 3),
                accel_y=round(random.uniform(-0.03, 0.03), 3),
                accel_z=round((7.29 if fallen else 9.81) + random.uniform(-0.04, 0.04), 3),
                gyro_x=round(random.uniform(-0.2, 0.2), 2),
                gyro_y=round(random.uniform(-0.2, 0.2), 2),
                gyro_z=round(random.uniform(-0.2, 0.2), 2),
            )
        if "tilt_switch" in sensors:
            packet["is_upright"] = not fallen

        live_wire = self.scenario == "electrocution" and uid == self.target("voltage")
        if "water_depth" in sensors:
            depth = 4.5 + 2.5 * math.sin(phase) + random.uniform(-0.3, 0.3)
            if self.scenario == "flood":
                depth = 28.0 + 12.0 * abs(math.sin(phase * 0.4))
            elif live_wire:
                depth = 24.0 + 8.0 * abs(math.sin(phase * 0.4))
            packet["water_depth"] = round(max(0.0, depth), 2)

        voltage = 230.0 + 6.0 * math.sin(phase) if live_wire else 0.0
        if "voltage" in sensors or "power_meter" in sensors:
            packet["voltage"] = round(voltage, 2)

        if "power_meter" in sensors:
            current = 0.42 + 0.05 * math.cos(phase * 0.5)
            packet.update(current=round(current, 3), power=round(voltage * current * 0.96, 2),
                          energy=round(12.4 + self.tick * 0.002, 3), frequency=50.0, pf=0.96)
        if "pzem" in sensors:
            current = 0.42 + 0.05 * math.cos(phase * 0.5)
            packet.update(
                current_a=round(current, 3),
                power=round(voltage * current * 0.96, 2),
                energy=round(12.4 + self.tick * 0.002, 3),
                frequency=50.0,
                pf=0.96,
            )
        if "dht11" in sensors:
            temperature = 24.0 + 1.5 * math.sin(phase * 0.3)
            humidity = 58.0 + 6.0 * math.sin(phase * 0.2)
            if fire_emergency:
                temperature, humidity = 62.0, 42.0
            packet.update(temperature=round(temperature, 1), humidity=round(humidity, 1))
        if "mq2" in sensors:
            packet["mq2"] = 85.0 if fire_emergency else round(8.0 + 2.0 * abs(math.sin(phase)), 1)
        if "mq7" in sensors:
            packet["mq7"] = 65.0 if fire_emergency else round(4.0 + 1.5 * abs(math.sin(phase)), 1)
        if "mq135" in sensors:
            packet["mq135"] = round(45.0 + 5.0 * abs(math.sin(phase)), 1)
        if "mq136" in sensors:
            packet["mq136"] = round(2.0 + 0.5 * abs(math.sin(phase)), 1)
        return packet
