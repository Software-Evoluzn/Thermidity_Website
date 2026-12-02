
import random
import time
import threading
from datetime import datetime
from getpass import getpass

import paho.mqtt.client as mqtt

# ==========================================
# MQTT BROKER SETTINGS
# ==========================================

MQTT_BROKER = "evoluzn.org"
MQTT_PORT = 18889
MQTT_USER = "evzin_led"
MQTT_PASS = getpass("Enter MQTT password: ")

# ==========================================
# REGISTERED TEST DEVICES
# ==========================================

DEVICE_CHANNELS = {
    "WTSF0C011": 4,
    "WTSF0C012": 12,
    "WTSF0C024": 24,
}

# Publish every 5 seconds for testing
PUBLISH_INTERVAL = 5

connected = threading.Event()

# ==========================================
# MQTT CALLBACKS
# ==========================================

def on_connect(client, userdata, flags,
               reason_code, properties):

    if reason_code == 0:
        print("\n[MQTT] Connected successfully")
        connected.set()
    else:
        print("[MQTT] Connection failed:", reason_code)
        connected.clear()


def on_disconnect(client, userdata,
                  disconnect_flags,
                  reason_code, properties):

    connected.clear()
    print("[MQTT] Disconnected:", reason_code)


# ==========================================
# GENERATE SENSOR PAYLOAD
# ==========================================

def generate_payload(device_id, channel_count):

    # Total temperature points include Neutral
    # 4  = T1-T3  + N
    # 12 = T1-T11 + N
    # 24 = T1-T23 + N

    temperatures = [
        round(random.uniform(22.0, 38.0), 2)
        for _ in range(channel_count - 1)
    ]

    # Neutral temperature
    neutral = round(
        random.uniform(22.0, 35.0), 2
    )

    # Relay values
    r1 = 0
    r2 = 0

    # External environmental sensor
    ext_temp = round(
        random.uniform(22.0, 30.0), 2
    )

    ext_rh = round(
        random.uniform(45.0, 65.0), 2
    )

    values = temperatures + [
        neutral,
        r1,
        r2,
        ext_temp,
        ext_rh
    ]

    data = ":".join(
        str(value) for value in values
    )

    # Same structure as actual hardware
    payload = f"{{device_id:{device_id}:{data}}}"

    return payload


# ==========================================
# MQTT CLIENT CONFIGURATION
# ==========================================

client = mqtt.Client(
    mqtt.CallbackAPIVersion.VERSION2,
    client_id="ThermidityMultiDeviceSimulator"
)

client.username_pw_set(
    MQTT_USER,
    MQTT_PASS
)

client.on_connect = on_connect
client.on_disconnect = on_disconnect

client.reconnect_delay_set(
    min_delay=2,
    max_delay=30
)

# ==========================================
# START PUBLISHING
# ==========================================

try:

    print("=" * 65)
    print("THERMIDITY MULTI DEVICE SIMULATOR")
    print("=" * 65)

    print(
        f"Connecting to {MQTT_BROKER}:{MQTT_PORT}"
    )

    client.connect(
        MQTT_BROKER,
        MQTT_PORT,
        keepalive=60
    )

    client.loop_start()

    if not connected.wait(timeout=15):
        raise ConnectionError(
            "MQTT connection timeout"
        )

    print("\nRegistered test devices:")

    for device_id, channel_count in DEVICE_CHANNELS.items():

        print(
            f"{device_id} - {channel_count} channels"
        )

    while True:

        if not connected.wait(timeout=15):
            print("Waiting for MQTT connection...")
            continue

        print("\n" + "=" * 65)

        print(
            "TIME:",
            datetime.now().strftime(
                "%Y-%m-%d %H:%M:%S"
            )
        )

        for device_id, channel_count in DEVICE_CHANNELS.items():

            # Individual device topic
            topic = f"{device_id}/status"

            payload = generate_payload(
                device_id,
                channel_count
            )

            result = client.publish(
                topic,
                payload,
                qos=1,
                retain=False
            )

            result.wait_for_publish(timeout=10)

            print("-" * 65)
            print("DEVICE:", device_id)
            print("CHANNELS:", channel_count)
            print("TOPIC:", topic)
            print("PAYLOAD:", payload)

            if result.is_published():
                print("STATUS: PUBLISHED SUCCESSFULLY")
            else:
                print("STATUS: PUBLISH FAILED")

        print(
            f"\nNext batch in {PUBLISH_INTERVAL} seconds..."
        )

        time.sleep(PUBLISH_INTERVAL)

except KeyboardInterrupt:

    print("\nSimulator stopped.")

except Exception as e:

    print("\nERROR:", e)

finally:

    client.disconnect()
    client.loop_stop()
