"""
Sends what the gateway ESP32 prints over USB to AWS IoT Core.

Reads the MESH_JSON: lines of the pole3 gateway sketch and publishes each to
niriksha/poles/<pole_id>/telemetry. Reconnects by itself after a lost cable or network.

    python bridge.py          # finds the USB port
    python bridge.py COM5     # or name it
"""
import json
import sys
import time
from pathlib import Path

import paho.mqtt.client as mqtt
import serial
from serial.tools import list_ports

HERE = Path(__file__).resolve().parent
BAUD = 115200


def find_port():
    usb = [p.device for p in list_ports.comports() if p.vid is not None]
    return usb[0] if usb else None


def connect():
    config = json.loads((HERE / "config.json").read_text(encoding="utf-8"))
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=config["client_id"])
    client.tls_set(certfile=str(HERE / "gateway.cert.pem"), keyfile=str(HERE / "gateway.private.key"))
    client.on_connect = lambda *args: print(f"Cloud connection: {args[3]}")
    client.on_disconnect = lambda *args: print("Cloud connection lost, retrying")
    client.connect_async(config["endpoint"], 8883)
    client.loop_start()
    return client


def publish(client, line):
    if "MESH_JSON:" not in line:
        return
    try:
        data = json.loads(line.split("MESH_JSON:", 1)[1])
        pole = int(data["pole_id"])
    except (ValueError, KeyError, TypeError):
        print(f"Skipped unreadable line: {line[:80]}")
        return
    if client.is_connected():
        client.publish(f"niriksha/poles/{pole}/telemetry", json.dumps(data))
        print(f"Sent pole {pole}")


def main():
    client = connect()
    chosen = sys.argv[1] if len(sys.argv) > 1 else None
    while True:
        port = chosen or find_port()
        if port is None:
            print("No USB serial device. Plug in the gateway board.")
            time.sleep(2)
            continue
        try:
            with serial.Serial(port, BAUD, timeout=1) as link:
                print(f"Reading {port}")
                while True:
                    publish(client, link.readline().decode("utf-8", errors="ignore").strip())
        except serial.SerialException as exc:
            print(f"{port}: {exc}. Close the Arduino Serial Monitor if it is open.")
            time.sleep(2)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
