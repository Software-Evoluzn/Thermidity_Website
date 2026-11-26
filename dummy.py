import random
import time
import paho.mqtt.client as mqtt

# MQTT Broker Settings
MQTT_BROKER = "evoluzn.org"
MQTT_PORT = 18889
MQTT_USER = "evzin_led"
MQTT_PASS = "63I9YhMaXpa49Eb"
TOPIC = "iot/sensor/data"

# Map device IDs to expected channel counts (before Neutral)
DEVICE_CHANNELS = {
    "WTSF0C011": 4,   # T1..T4 + Neutral (T5)
    "WTSF0C012": 12,  # T1..T12 + Neutral (T13)
    "WTSF0C013": 24,  # T1..T24 + Neutral (T25)
}


def format_with_neutral(raw_payload: str) -> str:
    parts = [p.strip() for p in raw_payload.split(":")]
    if len(parts) < 7:
        return raw_payload

    device_id = parts[0]
    ch_count = DEVICE_CHANNELS.get(device_id)

    # Fallback detection based on total fields if a new device ID follows the same pattern
    # Expected layout without Neutral: [device_id, T1..Tn, R1, R2, rel_temp, rel_hum] -> len = 1 + n + 4
    if ch_count is None and (len(parts) - 5) in (4, 12, 24):
        ch_count = len(parts) - 5

    if ch_count is None or len(parts) < ch_count + 5:
        return raw_payload

    temps = parts[1 : 1 + ch_count]
    tail = parts[1 + ch_count :]  # [R1, R2, rel_temp, rel_hum]

    # Neutral point value (T5 for 4-ch, T13 for 12-ch, T25 for 24-ch) in 22.0°C - 44.0°C range
    neutral_val = str(round(random.uniform(22.0, 44.0), 2))

    rebuilt = [device_id] + temps + [neutral_val] + tail
    return ":".join(rebuilt)


def on_connect(client, userdata, flags, rc, properties=None):
    if rc == 0:
        print(f"Connected successfully to MQTT Broker! Subscribing to: {TOPIC}")
        client.subscribe(TOPIC)
    else:
        print(f"Connection failed with return code {rc}")


def on_message(client, userdata, msg):
    raw_payload = msg.payload.decode().strip()
    enriched_payload = format_with_neutral(raw_payload)
    print(f"[SUBSCRIBE RECEIVED] Topic: {msg.topic} | Payload: {enriched_payload}")


client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, "MultiDeviceSimulator")
client.username_pw_set(MQTT_USER, MQTT_PASS)
client.on_connect = on_connect
client.on_message = on_message


def generate_payload(device_id, channel_count):
    parts = [device_id]

    # 1. Temperature channels (T1 to T_n) in 22.0°C - 44.0°C range
    for _ in range(channel_count):
        parts.append(str(round(random.uniform(22.0, 44.0), 2)))

    # 2. Relay Values (R1, R2)
    relay_options = [(0, 1), (1, 1), (1, 0), (0, 0), (10, 0)]
    r1, r2 = random.choice(relay_options)
    parts.append(str(r1))
    parts.append(str(r2))

    # 3. Relative Temperature & Relative Humidity
    parts.append(str(round(random.uniform(22.0, 30.0), 2)))
    parts.append(str(round(random.uniform(40.0, 90.0), 2)))

    return ":".join(parts)


try:
    print(f"Attempting to connect to {MQTT_BROKER}:{MQTT_PORT}...")
    client.connect(MQTT_BROKER, MQTT_PORT, 60)
    client.loop_start()

    print("Publisher & Subscriber running. Publishing every 5 seconds. Press Ctrl+C to stop.\n")

    while True:
        payload_4 = generate_payload("WTSF0C011", 4)
        payload_12 = generate_payload("WTSF0C012", 12)
        payload_24 = generate_payload("WTSF0C013", 24)

        client.publish(TOPIC, payload_4)
        client.publish(TOPIC, payload_12)
        client.publish(TOPIC, payload_24)

        print("Published data batch for WTSF0C011, WTSF0C012, WTSF0C013")
        time.sleep(60)

except KeyboardInterrupt:
    print("\nStopping script...")
    client.loop_stop()
    client.disconnect()