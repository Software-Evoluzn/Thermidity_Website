"""
Thermidity — live multi-device dashboard on the IntelliTemp backend
-------------------------------------------------------------------
This is Thermidity's dashboard UI (templates/index.html, static/js/device.js)
served on top of an IntelliTemp-style backend:

  * MySQL storage (mysql-connector-python) — no SQLite
  * Login / Register / Logout with company-based access control
  * Provider admin page to register a company's devices + alert recipients
  * MQTT subscriber that subscribes per registered device and writes readings
    into MySQL sensor_datanew

Passwords are hashed with werkzeug (plain-text rows are upgraded on first login).
All secrets/connection details are read from environment variables with local
defaults — see README.md.

Run:
    pip install -r requirements.txt
    python app.py              # http://127.0.0.1:5000/
"""



import json
import os
import datetime
import math
import smtplib
import ssl
import re
import requests
from email.message import EmailMessage
from concurrent.futures import ThreadPoolExecutor

import mysql.connector
from flask import (Flask, render_template, jsonify, request, session,
                   redirect, url_for)
from jinja2 import TemplateNotFound
from werkzeug.security import generate_password_hash, check_password_hash
import paho.mqtt.client as mqtt


# ---------------------------------------------------------------------
# Config (direct VPS deployment)
# ---------------------------------------------------------------------

app = Flask(__name__)

app.secret_key = os.environ.get("THERMIDITY_SECRET_KEY") or os.urandom(32)


# Email and SMS settings
SMTP_SERVER = 'smtp.gmail.com'
SMTP_PORT = 587
SENDER_EMAIL = 'evoluzn999@gmail.com'
SENDER_NAME = 'Evoluzn Team'
SENDER_PASSWORD = 'ewmjsmoehhhvnxuz'
FAST2SMS_API_KEY ='bpNGDhrI3AEHXMJdzsiuPWlRTt10CjoUVYFfcg9m2qS8Z65kKy6VS3s1wGZTfEFC4n8boLtPlAcxOvkN'
SMS_SENDER_ID = 'EVZIND'
SMS_TEMPLATE_ID = '217514'
SMS_ROUTE = 'dlt'

# Database
db_config = {
    "host": 'localhost',
    "user":  'root',
    "password": 'root',
    "database":"thermidity_local",
    "port":3306,
    "autocommit":True
}


# MQTT Broker Settings
MQTT_BROKER = 'evoluzn.org'
MQTT_PORT = 18889
MQTT_USER = 'evzin_led'
MQTT_PASS = '63I9YhMaXpa49Eb'
DEVICE_OFFLINE_TIMEOUT = 180


# Behaviour
START_MQTT = True

DEFAULT_THRESHOLD = 65          # fallback when a device has no threshold set
EXPECTED_PER_DAY = 1440         # 60s cadence -> 24*60 readings/day

MAX_CHANNELS = 24
TEMP_COLUMNS = [f"T{i}" for i in range(1, MAX_CHANNELS + 1)]
SUPPORTED_CHANNELS = (4, 12, 24)

def connect_db():
    """Connect to MySQL."""
    return mysql.connector.connect(**db_config)


def ensure_database():
    """Create the target database if it doesn't exist yet."""
    server_cfg = {k: v for k, v in db_config.items() if k != "database"}
    conn = mysql.connector.connect(**server_cfg)
    cursor = conn.cursor()
    try:
        cursor.execute(
            f"CREATE DATABASE IF NOT EXISTS `{db_config['database']}` "
            "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci")
        conn.commit()
        print(f"[db] database '{db_config['database']}' ready")
    finally:
        cursor.close()
        conn.close()


def _to_float(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def dew_point(temp_c, rh):
    """Magnus-formula dew point (degC) from air temperature and % RH."""
    if temp_c is None or rh is None or not math.isfinite(temp_c) or not math.isfinite(rh) or not 0 < rh <= 100 or not -45 <= temp_c <= 60:
        return None
    a, b = 17.62, 243.12
    g = math.log(rh / 100.0) + (a * temp_c) / (b + temp_c)
    return round((b * g) / (a - g), 1)


# ---------------------------------------------------------------------
# Schema
# ---------------------------------------------------------------------
def create_tables():
    conn = connect_db()
    cursor = conn.cursor()

    user_table = """
        CREATE TABLE IF NOT EXISTS user_table (
            id INT AUTO_INCREMENT PRIMARY KEY,
            company_name VARCHAR(255),
            email VARCHAR(100) UNIQUE,
            password VARCHAR(255),
            is_active BOOLEAN DEFAULT TRUE,
            is_admin BOOLEAN DEFAULT FALSE,
            inserttimestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            profile_img VARCHAR(255) DEFAULT NULL
        )
    """
    device_table = """
        CREATE TABLE IF NOT EXISTS device_table (
            id INT AUTO_INCREMENT PRIMARY KEY,
            company_name VARCHAR(50) NOT NULL,
            device_type VARCHAR(255) NOT NULL,
            device_name VARCHAR(255) NOT NULL UNIQUE,
            is_active BOOLEAN DEFAULT TRUE,
            graph_duration INT DEFAULT 60,
            device_location VARCHAR(255) NULL,
            device_unit VARCHAR(50) NULL,
            threshold INT NULL,
            timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """


    t_cols_sql = ",\n            ".join(f"{col} FLOAT NULL" for col in TEMP_COLUMNS)
    sensor_datanew = f"""
        CREATE TABLE IF NOT EXISTS sensor_datanew (
            id INT AUTO_INCREMENT PRIMARY KEY,
            device_id VARCHAR(50) NOT NULL,
            channel_count INT DEFAULT 4,
            {t_cols_sql},
            N FLOAT NULL,
            R1 FLOAT NULL,
            R2 FLOAT NULL,
            int_temp FLOAT NULL,
            int_rh FLOAT NULL,
            ext_temp FLOAT NULL,
            ext_rh FLOAT NULL,
            threshold INT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_device_ts (device_id, timestamp)
        )
    """
    device_status = """
        CREATE TABLE IF NOT EXISTS device_status (
            id INT AUTO_INCREMENT PRIMARY KEY,
            device_id VARCHAR(50) NOT NULL,
            device_status VARCHAR(20) DEFAULT 'offline',
            last_update TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        )
    """
    alert_temp = """
        CREATE TABLE IF NOT EXISTS alert_temp (
            id INT AUTO_INCREMENT PRIMARY KEY,
            device_name VARCHAR(255) NOT NULL,
            message TEXT NOT NULL,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            exceeded_phases VARCHAR(255),
            action_taken TEXT NULL,
            action_timestamp DATETIME NULL,
            mail_sent_flag INT DEFAULT 0
        )
    """
    companies_email = """
        CREATE TABLE IF NOT EXISTS companies_email (
            id INT AUTO_INCREMENT PRIMARY KEY,
            company_name VARCHAR(255) NOT NULL,
            email_id VARCHAR(255) NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uniq_company_email (company_name, email_id)
        )
    """
    companies_phone = """
        CREATE TABLE IF NOT EXISTS companies_phone (
            id INT AUTO_INCREMENT PRIMARY KEY,
            company_name VARCHAR(255) NOT NULL,
            mobile_number VARCHAR(20) NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uniq_company_phone (company_name, mobile_number)
        )
    """

    


    # Custom display names for each panel connection (Channel 1..4 / Neutral)
    channel_names = """
        CREATE TABLE IF NOT EXISTS channel_names (
            id INT AUTO_INCREMENT PRIMARY KEY,
            device_id VARCHAR(255) NOT NULL,
            channel_key VARCHAR(10) NOT NULL,
            custom_name VARCHAR(100) NOT NULL,
            updated_by VARCHAR(100) NULL,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uq_device_channel (device_id, channel_key)
        )
    """

    tables = [user_table, device_table, sensor_datanew,
              device_status, alert_temp, companies_email, companies_phone,
              channel_names]

    try:
        for t in tables:
            cursor.execute(t)

        cursor.execute("""CREATE TABLE IF NOT EXISTS notification_recipients (
            company_key VARCHAR(255) PRIMARY KEY,
            emails TEXT NOT NULL,
            phones TEXT NOT NULL
        )""")

        add_if_missing = [
            ("sensor_datanew", "int_temp FLOAT NULL"),
            ("sensor_datanew", "int_rh FLOAT NULL"),
            ("sensor_datanew", "ext_temp FLOAT NULL"),
            ("sensor_datanew", "ext_rh FLOAT NULL"),
            ("device_table", "threshold INT NULL"),
            ("device_table", "email_enabled BOOLEAN DEFAULT FALSE"),
            ("device_table", "sms_enabled BOOLEAN DEFAULT FALSE"),
            ("alert_temp", "sms_sent_flag INT DEFAULT 0"),
            ("alert_temp", "resolved_at DATETIME NULL"),
            ("alert_temp", "notification_managed BOOLEAN DEFAULT FALSE"),
            ("alert_temp", "last_notification_at DATETIME NULL"),
            ("user_table", "is_admin BOOLEAN DEFAULT FALSE"),
        ]
        for table, coldef in add_if_missing:
            try:
                cursor.execute(f"ALTER TABLE {table} ADD COLUMN {coldef}")
            except mysql.connector.Error as err:
                if err.errno != 1060:
                    raise

        conn.commit()
        print("[db] tables ready (including sensor_datanew)")
    except mysql.connector.Error as err:
        print(f"[db] create_tables error: {err}")
    finally:
        cursor.close()
        conn.close()


# ---------------------------------------------------------------------
# Auth helpers
# ---------------------------------------------------------------------
def is_admin(email):
    if not email:
        return False
    conn = connect_db()
    cursor = conn.cursor(dictionary=True)
    try:
        cursor.execute("SELECT is_admin FROM user_table WHERE email=%s", (email,))
        row = cursor.fetchone()
        return bool(row and row.get("is_admin"))
    except Exception:
        return False
    finally:
        cursor.close()
        conn.close()


def has_access(email):
    if not email:
        return False
    if is_admin(email):
        return True
    conn = connect_db()
    cursor = conn.cursor(dictionary=True)
    try:
        cursor.execute("SELECT company_name FROM user_table WHERE email=%s", (email,))
        user = cursor.fetchone()
        if not user or not user.get("company_name"):
            return False
        cursor.execute("""SELECT 1 FROM companies_email
                          WHERE LOWER(TRIM(email_id))=LOWER(TRIM(%s))
                            AND LOWER(TRIM(company_name))=LOWER(TRIM(%s)) LIMIT 1""",
                       (email, user["company_name"]))
        return cursor.fetchone() is not None
    except Exception as e:
        print(f"[access] check error: {e}")
        return False
    finally:
        cursor.close()
        conn.close()


def get_user_company():
    email = session.get("email")
    if not email:
        return None, None
    conn = connect_db()
    cursor = conn.cursor(dictionary=True)
    try:
        cursor.execute("SELECT company_name FROM user_table WHERE email=%s", (email,))
        row = cursor.fetchone()
        return email, (row["company_name"] if row else None)
    except Exception:
        return email, None
    finally:
        cursor.close()
        conn.close()


def _request_data():
    return request.get_json(silent=True) or request.form


# ---------------------------------------------------------------------
# MQTT & sensor_datanew ingestion
# ---------------------------------------------------------------------
registered_devices = set()
mqtt_client = None


def get_registered_devices():
    conn = connect_db()
    cursor = conn.cursor()
    try:
        cursor.execute("""
            SELECT DISTINCT d.device_name
            FROM device_table d
            JOIN user_table u
              ON LOWER(TRIM(u.company_name)) = LOWER(TRIM(d.company_name))
            WHERE d.is_active = 1 AND u.is_active = 1
        """)
        return {row[0] for row in cursor.fetchall() if row and row[0] and is_intellitemp(row[0])}
    except Exception as e:
        print(f"[mqtt] registered devices load failed: {e}")
        return set()
    finally:
        cursor.close()
        conn.close()


def is_intellitemp(name):
    return name.startswith("IntelliTemp")

def get_device_topics(name):
    return [f"{name}/status"] if is_intellitemp(name) else []


def get_device_from_topic(topic):
    base, sep, suffix = topic.partition("/")
    return base if sep and suffix == "status" else None

def subscribe_device(name):
    if not is_intellitemp(name):
        return
    registered_devices.add(name)
    if mqtt_client is not None and mqtt_client.is_connected():
        for topic in get_device_topics(name):
            mqtt_client.subscribe(topic, qos=0)
            print(f"[mqtt] subscribed -> {topic}")


def unsubscribe_device(name):
    registered_devices.discard(name)
    if mqtt_client is not None and mqtt_client.is_connected():
        for topic in get_device_topics(name):
            try:
                mqtt_client.unsubscribe(topic)
                print(f"[mqtt] unsubscribed -> {topic}")
            except Exception:
                pass


def device_is_online(device_id):
    conn = connect_db()
    cur = conn.cursor()
    try:
        cur.execute("SELECT device_status FROM device_status WHERE device_id=%s ORDER BY last_update DESC LIMIT 1", (device_id,))
        status = cur.fetchone()
        if not status or status[0].lower() != "online":
            return False
        cur.execute("SELECT timestamp FROM sensor_datanew WHERE device_id=%s ORDER BY timestamp DESC LIMIT 1", (device_id,))
        row = cur.fetchone()
        return bool(row and 0 <= (datetime.datetime.now() - row[0]).total_seconds() <= DEVICE_OFFLINE_TIMEOUT)
    finally:
        cur.close()
        conn.close()


def get_threshold(device_id):
    conn = connect_db()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT threshold FROM device_table WHERE device_name=%s LIMIT 1",
                       (device_id,))
        row = cursor.fetchone()
        if row and row[0] is not None:
            return row[0]
    except mysql.connector.Error as e:
        print(f"[db] threshold fetch error: {e}")
    finally:
        cursor.close()
        conn.close()
    return DEFAULT_THRESHOLD

def set_threshold(device_id, threshold):
    conn = connect_db()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "UPDATE device_table SET threshold=%s WHERE device_name=%s",
            (threshold, device_id),
        )
        
        conn.commit()
        return True
    except mysql.connector.Error as e:
        conn.rollback()
        print(f"[db] threshold update error: {e}")
        return False
    finally:
        cursor.close()
        conn.close()

@app.route("/api/threshold", methods=["POST"])
def api_set_threshold():

    if not session.get("email"):
        return jsonify({
            "status": "error",
            "message": "Login required"
        }), 401

    data = request.get_json(silent=True) or {}
    device_id = (data.get("device_id") or "").strip()

    try:
        threshold = int(round(float(data.get("threshold"))))
    except (TypeError, ValueError, OverflowError):
        return jsonify({
            "status": "error",
            "message": "Invalid threshold"
        }), 400

    if not device_id or threshold <= 0 or threshold > 250:
        return jsonify({
            "status": "error",
            "message": "Invalid device or threshold"
        }), 400

    # NEW: Verify device access
    allowed = {
        d["device_name"]
        for d in visible_devices(session["email"])
    }

    if device_id not in allowed:
        return jsonify({
            "status": "error",
            "message": "Device access denied"
        }), 403

    if not is_intellitemp(device_id):
        return jsonify(status="error", message="Use the WTS backend for this device", mqtt_published=False), 409
    if not device_is_online(device_id):
        return jsonify(status="error", message="Device offline or no recent readings", mqtt_published=False), 409
    if mqtt_client is None or not mqtt_client.is_connected():
        return jsonify(status="error", message="MQTT broker disconnected", mqtt_published=False), 503

    # Save threshold in database
    if not set_threshold(device_id, threshold):
        return jsonify({
            "status": "error",
            "message": "Database update failed"
        }), 500

    # Synchronize the saved threshold with the physical device.
    topic = f"{device_id}/control"
    message = f"thresholdTempForAlert:{threshold}"
    published = False
    try:
        if mqtt_client is None or not mqtt_client.is_connected():
            raise RuntimeError("MQTT client disconnected")
        info = mqtt_client.publish(topic, message, qos=0, retain=False)
        if info.rc != mqtt.MQTT_ERR_SUCCESS:
            raise RuntimeError(f"MQTT publish rc={info.rc}")
        info.wait_for_publish(timeout=5)
        published = info.is_published()
        if not published:
            raise RuntimeError("MQTT publish timed out")
        print(f"[mqtt -> control] {topic}: {message}")
    except Exception as exc:
        print(f"[mqtt] threshold publish failed for {device_id}: {exc}")

    return jsonify({
        "status": "success",
        "device_id": device_id,
        "threshold": threshold,
        "mqtt_published": published,
        "message": ("Threshold saved and MQTT command published; device acknowledgement not verified" if published else
                    "Threshold saved in database; MQTT command not confirmed. Retry when connected.")
    })
# ---------------------------------------------------------------------
# Editable panel-connection (channel) names
# ---------------------------------------------------------------------
CHANNEL_KEYS = set(TEMP_COLUMNS) | {"N"}
MAX_CHANNEL_NAME_LEN = 40


def get_channel_names(device_id):
    """Return {channel_key: custom_name} for one device."""
    conn = connect_db()
    cursor = conn.cursor()
    try:
        cursor.execute(
            "SELECT channel_key, custom_name FROM channel_names WHERE device_id=%s",
            (device_id,),
        )
        return {k: n for k, n in cursor.fetchall()}
    except mysql.connector.Error as e:
        print(f"[db] channel_names fetch error: {e}")
        return {}
    finally:
        cursor.close()
        conn.close()


def set_channel_name(device_id, channel_key, name, email):
    """Save a custom name. An empty name removes it (back to the default)."""
    conn = connect_db()
    cursor = conn.cursor()
    try:
        if name:
            cursor.execute(
                """INSERT INTO channel_names (device_id, channel_key, custom_name, updated_by)
                   VALUES (%s, %s, %s, %s)
                   ON DUPLICATE KEY UPDATE custom_name=VALUES(custom_name),
                                           updated_by=VALUES(updated_by)""",
                (device_id, channel_key, name, email),
            )
        else:
            cursor.execute(
                "DELETE FROM channel_names WHERE device_id=%s AND channel_key=%s",
                (device_id, channel_key),
            )
        conn.commit()
        return True
    except mysql.connector.Error as e:
        conn.rollback()
        print(f"[db] channel_names update error: {e}")
        return False
    finally:
        cursor.close()
        conn.close()


@app.route("/api/channel-name", methods=["POST"])
def api_set_channel_name():
    email = session.get("email")
    if not email:
        return jsonify({"status": "error", "message": "Login required"}), 401

    data = request.get_json(silent=True) or {}
    device_id = (data.get("device_id") or "").strip()
    channel_key = (data.get("channel_key") or "").strip()
    # collapse whitespace / strip control characters
    name = " ".join("".join(ch for ch in str(data.get("name") or "")
                            if ch.isprintable()).split())

    if channel_key not in CHANNEL_KEYS:
        return jsonify({"status": "error", "message": "Invalid channel"}), 400
    if len(name) > MAX_CHANNEL_NAME_LEN:
        return jsonify({"status": "error",
                        "message": f"Name must be {MAX_CHANNEL_NAME_LEN} characters or fewer"}), 400

    # the user may only rename channels of devices they can see
    allowed = {d["device_name"] for d in visible_devices(email)}
    if device_id not in allowed:
        return jsonify({"status": "error", "message": "Device not found"}), 404

    if not set_channel_name(device_id, channel_key, name, email):
        return jsonify({"status": "error", "message": "Database update failed"}), 500

    return jsonify({"status": "success", "device_id": device_id,
                    "channel_key": channel_key, "name": name})


def insert_sensor_datanew(device_id, channel_count, temps, neutral_val,
                          r1, r2, ext_temp, ext_rh, threshold, int_temp=None, int_rh=None):
    """Insert a 4/12/24-channel reading (with Neutral N, relays R1/R2,
    relative temp, and relative humidity) into sensor_datanew."""
    conn = connect_db()
    cursor = conn.cursor()
    padded_temps = (temps + [None] * MAX_CHANNELS)[:MAX_CHANNELS]
    cols = ["device_id", "channel_count"] + TEMP_COLUMNS + [
        "N", "R1", "R2", "int_temp", "int_rh", "ext_temp", "ext_rh", "threshold", "timestamp"
    ]
    placeholders = ", ".join(["%s"] * len(cols))
    col_list = ", ".join(cols)
    values = (
        [device_id, channel_count]
        + padded_temps
        + [neutral_val, r1, r2, int_temp, int_rh, ext_temp, ext_rh, threshold, datetime.datetime.now()]
    )
    try:
        cursor.execute(f"INSERT INTO sensor_datanew ({col_list}) VALUES ({placeholders})", values)
        conn.commit()
    except mysql.connector.Error as e:
        print(f"[db] insert_sensor_datanew error: {e}")
        raise
    finally:
        cursor.close()
        conn.close()


def save_device_status(device_id, status):
    conn = connect_db()
    cursor = conn.cursor(buffered=True)
    try:
        cursor.execute("SELECT id FROM device_status WHERE device_id=%s", (device_id,))
        if cursor.fetchone():
            cursor.execute("UPDATE device_status SET device_status=%s, last_update=%s WHERE device_id=%s",
                           (status, datetime.datetime.now(), device_id))
        else:
            cursor.execute("INSERT INTO device_status (device_id, device_status, last_update) VALUES (%s,%s,%s)",
                           (device_id, status, datetime.datetime.now()))
        conn.commit()
    except mysql.connector.Error as e:
        print(f"[db] save_device_status error: {e}")
    finally:
        cursor.close()
        conn.close()



def _parse_channel_payload(payload, device_id, expected_count):
    """Four environmental fields followed by channel readings and WIFI."""
    frame = payload.strip()
    if not (frame.startswith("{") and frame.endswith("}")):
        raise ValueError("Missing IntelliTemp frame delimiters")
    match = re.fullmatch(
        r"device_id:([^:]+):([^:]+):(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}):(.+)",
        frame[1:-1].strip(),
    )
    if not match or match.group(1) != device_id:
        raise ValueError("Invalid IntelliTemp header or device ID mismatch")
    fields = [x.strip() for x in match.group(4).split(":")]
    if len(fields) < 4 or fields[-1].upper() != "WIFI":
        raise ValueError("Invalid IntelliTemp status trailer")
    if expected_count not in SUPPORTED_CHANNELS:
        raise ValueError("Unsupported registered channel count")
    if len(fields) != expected_count + 5:
        raise ValueError(f"Expected {expected_count} channels and four environmental fields")
    header = [_to_float(x) for x in fields[:4]]
    if any(x is None or not math.isfinite(x) for x in header):
        raise ValueError("Invalid environmental reading")
    int_temp, int_rh, ext_temp, ext_rh = header
    readings = [_to_float(x) for x in fields[4:-1]]
    if any(x is None or not math.isfinite(x) for x in readings):
        raise ValueError("Invalid temperature reading")
    return expected_count, readings[:-1], readings[-1], None, None, ext_temp, ext_rh, int_temp, int_rh


def registered_channel_count(device_id):
    conn = connect_db()
    cur = conn.cursor()
    try:
        cur.execute("SELECT device_type FROM device_table WHERE device_name=%s AND is_active=1", (device_id,))
        row = cur.fetchone()
        return int(row[0]) if row else None
    finally:
        cur.close()
        conn.close()

# Notification providers (configure on the server, never in public GitHub).
notification_pool = ThreadPoolExecutor(max_workers=4)



def notification_delivery(alert_id, device, details, message, emails, phones):

    # ==================================================
    # INITIALIZE NOTIFICATION STATUS
    # ==================================================

    device_id = device["device_name"]
    company_key = device["company_name"].strip().lower()

    results = {
        "mail_sent_flag": 0,
        "sms_sent_flag": 0
    }

    email_status = "NO_RECIPIENTS"
    sms_status = "NO_RECIPIENTS"

    email_error = None
    sms_error = None

    email_sent_at = None
    sms_sent_at = None

    email_success_count = 0

    # ==================================================
    # SEND EMAIL NOTIFICATION
    # ==================================================

    if emails:
        try:
            with app.app_context():
                html = render_template(
                    "alert.html",
                    device_name=device_id,
                    location=device["device_location"],
                    device_unit=device["device_unit"],
                    exceeded_phases=details,
                    threshold=message
                )

            with smtplib.SMTP(
                SMTP_SERVER,
                SMTP_PORT,
                timeout=20
            ) as server:

                server.starttls(
                    context=ssl.create_default_context()
                )

                server.login(
                    SENDER_EMAIL,
                    SENDER_PASSWORD
                )

                for address in emails:
                    try:
                        msg = EmailMessage()

                        msg["From"] = (
                            f"{SENDER_NAME} <{SENDER_EMAIL}>"
                        )

                        msg["To"] = address

                        msg["Subject"] = (
                            f"Thermidity temperature alert: {device_id}"
                        )

                        msg.set_content(
                            message + "\n" + details
                        )

                        msg.add_alternative(
                            html,
                            subtype="html"
                        )

                        server.send_message(msg)

                        email_success_count += 1
                        email_sent_at = datetime.datetime.now()

                        print(
                            f"[EMAIL] Accepted for {address}"
                        )

                    except Exception as exc:
                        email_error = type(exc).__name__

                        print(
                            f"[EMAIL] Failed for {address}: "
                            f"{email_error}"
                        )

        except Exception as exc:
            email_error = type(exc).__name__

            print(f"[EMAIL] Failed: {email_error}")

        if email_success_count == len(emails):
            email_status = "SENT"
            results["mail_sent_flag"] = 1
            email_error = None

        elif email_success_count > 0:
            email_status = "PARTIAL"

        else:
            email_status = "FAILED"

    elif not device.get("email_enabled", True):
        email_status = "DISABLED"

    # ==================================================
    # SEND SMS NOTIFICATION
    # ==================================================

    if phones:
        try:
            response = requests.get(
                "https://www.fast2sms.com/dev/bulkV2",
                params={
                    "authorization": FAST2SMS_API_KEY,
                    "route": SMS_ROUTE,
                    "sender_id": SMS_SENDER_ID,
                    "message": SMS_TEMPLATE_ID,
                    "numbers": ",".join(phones),

                    "variables_values": (
                        "High Temperature DETECTED|"
                        + device_id
                        + "|"
                        + datetime.datetime.now().strftime(
                            "%d %b %Y %H:%M:%S"
                        )
                    )
                },
                timeout=15
            )

            response.raise_for_status()

            response_data = response.json()

            if response_data.get("return") is not True:
                raise ValueError("Fast2SMS rejected the request")

            results["sms_sent_flag"] = 1

            sms_status = "SENT"
            sms_sent_at = datetime.datetime.now()

            print(
                f"[SMS] Accepted for device {device_id}"
            )

        except Exception as exc:
            sms_status = "FAILED"
            sms_error = type(exc).__name__

            print(f"[SMS] Failed: {sms_error}")

    elif not device.get("sms_enabled", True):
        sms_status = "DISABLED"

    # ==================================================
    # UPDATE DATABASE
    # ==================================================

    conn = connect_db()
    cur = conn.cursor()

    try:

        # Update alert_temp table
        cur.execute("""
            UPDATE alert_temp
            SET
                mail_sent_flag = %s,
                sms_sent_flag = %s,
                last_notification_at = NOW()
            WHERE id = %s
        """, (
            results["mail_sent_flag"],
            results["sms_sent_flag"],
            alert_id
        ))

        # Update notification_recipients table
        cur.execute("""
            UPDATE notification_recipients
            SET
                email_status = %s,
                sms_status = %s,

                email_sent_at = COALESCE(
                    %s, email_sent_at
                ),

                sms_sent_at = COALESCE(
                    %s, sms_sent_at
                ),

                email_error = %s,
                sms_error = %s,
                last_device_id = %s,
                updated_at = NOW()

            WHERE company_key = %s
        """, (
            email_status,
            sms_status,
            email_sent_at,
            sms_sent_at,
            email_error,
            sms_error,
            device_id,
            company_key
        ))

        conn.commit()

        # Notification summary
        print("=" * 50)
        print("[NOTIFICATION STATUS]")
        print(f"Company : {company_key}")
        print(f"Device  : {device_id}")
        print(f"Alert ID: {alert_id}")
        print(f"Email   : {email_status}")
        print(f"SMS     : {sms_status}")
        print("=" * 50)

    except Exception as exc:
        conn.rollback()

        print(
            "[DATABASE] Notification status update failed:",
            type(exc).__name__
        )

    finally:
        cur.close()
        conn.close()


def maybe_raise_alert(dev, values, threshold):
    valid = {k:v for k,v in values.items() if v is not None and math.isfinite(v)}
    high = {k:v for k,v in valid.items() if v >= threshold}
    conn = connect_db()
    cur = conn.cursor(dictionary=True)
    job = None
    try:
        conn.start_transaction()
        cur.execute("SELECT * FROM device_table WHERE device_name=%s AND is_active=1 FOR UPDATE", (dev,))
        device = cur.fetchone()
        if not device:
            return
        cur.execute("SELECT id FROM alert_temp WHERE device_name=%s AND notification_managed=1 AND resolved_at IS NULL", (dev,))
        active = cur.fetchall()
        if not high:
            if len(valid) == len(values):
                cur.execute("UPDATE alert_temp SET resolved_at=NOW() WHERE device_name=%s AND notification_managed=1 AND resolved_at IS NULL", (dev,))
            conn.commit()
            return
        if active:
            conn.commit()
            return
        cur.execute("SELECT channel_key,custom_name FROM channel_names WHERE device_id=%s", (dev,))
        names = {r["channel_key"]:r["custom_name"] for r in cur.fetchall()}
        details = ", ".join(f"{names.get(k,k)} ({v:g}°C)" for k,v in high.items())
        message = f"Temperature reached or exceeded {threshold:g}°C"
        cur.execute("INSERT INTO alert_temp (device_name,message,exceeded_phases,notification_managed) VALUES (%s,%s,%s,1)", (dev,message,", ".join(high)))
        alert_id = cur.lastrowid
        emails, phones = [], []
        company = device["company_name"]
        contacts = load_notification_recipients(cur, company)
        if device["email_enabled"] and SENDER_EMAIL and SENDER_PASSWORD:
            emails = contacts["emails"]
        if device["sms_enabled"] and FAST2SMS_API_KEY:
            phones = contacts["phones"]
        conn.commit()
        job = (alert_id, device, details, message, emails, phones)
    finally:
        conn.rollback(); cur.close(); conn.close()
    if job:
        print(f"[alert] {dev}: {message}; email recipients={len(job[-2])}, SMS recipients={len(job[-1])}")
        notification_pool.submit(notification_delivery, *job)

def normalize_notification_phone(value):
    value = re.sub(r"[\s-]", "", value)
    if value.startswith("+91"):
        value = value[3:]
    return value if re.fullmatch(r"[6-9][0-9]{9}", value) else None


def load_notification_recipients(cur, company):
    cur.execute("SELECT emails, phones FROM notification_recipients WHERE company_key=%s", (company.strip().lower(),))
    row = cur.fetchone()
    if row:
        return {"emails": json.loads(row["emails"]), "phones": json.loads(row["phones"])}
    cur.execute("SELECT email_id FROM companies_email WHERE LOWER(TRIM(company_name))=LOWER(TRIM(%s))", (company,))
    emails = sorted({r["email_id"].strip().lower() for r in cur.fetchall() if r["email_id"]})
    cur.execute("SELECT mobile_number FROM companies_phone WHERE LOWER(TRIM(company_name))=LOWER(TRIM(%s))", (company,))
    phones = sorted({n for r in cur.fetchall() if (n := normalize_notification_phone(r["mobile_number"] or ""))})
    return {"emails": emails, "phones": phones}


@app.route("/api/notification-recipients/<device_id>", methods=["GET", "POST"])
def notification_recipients(device_id):
    email = session.get("email")
    if not email or not is_admin(email):
        return jsonify(error="Administrator required"), 403
    device = next((d for d in visible_devices(email) if d["device_name"] == device_id), None)
    if not device:
        return jsonify(error="Device not accessible"), 403
    company = device["company_name"]
    conn = connect_db()
    cur = conn.cursor(dictionary=True)
    try:
        if request.method == "POST":
            data = request.get_json(silent=True) or {}
            emails, phones = data.get("emails"), data.get("phones")
            if any(not isinstance(v, list) or len(v) > 100 or any(not isinstance(x, str) for x in v) for v in (emails, phones)):
                return jsonify(error="Invalid recipient list (maximum 100 per type)"), 400
            emails = [x.strip().lower() for x in emails if x.strip()]
            if any(len(x)>254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", x) for x in emails):
                return jsonify(error="Enter valid email addresses"), 400
            phones = [normalize_notification_phone(x) for x in phones if x.strip()]
            if None in phones:
                return jsonify(error="Enter valid Indian mobile numbers"), 400
            cur.execute("""INSERT INTO notification_recipients (company_key, emails, phones)
                VALUES (%s,%s,%s) ON DUPLICATE KEY UPDATE emails=VALUES(emails), phones=VALUES(phones)""",
                (company.strip().lower(), json.dumps(sorted(set(emails))), json.dumps(sorted(set(phones)))))
            conn.commit()
        return jsonify(company=company, **load_notification_recipients(cur, company))
    finally:
        cur.close()
        conn.close()


@app.route("/api/notifications/<device_id>", methods=["GET", "POST"])
def notification_settings(device_id):
    email = session.get("email")
    if not email or not is_admin(email):
        return jsonify(error="Administrator required"), 403
    if device_id not in {d["device_name"] for d in visible_devices(email)}:
        return jsonify(error="Device not accessible"), 403
    conn = connect_db()
    cur = conn.cursor(dictionary=True)
    try:
        if request.method == "POST":
            data = request.get_json(silent=True) or {}
            if any(type(data.get(k)) is not bool for k in ("email_enabled", "sms_enabled")):
                return jsonify(error="Invalid settings"), 400
            cur.execute("UPDATE device_table SET email_enabled=%s,sms_enabled=%s WHERE device_name=%s",
                        (data["email_enabled"],data["sms_enabled"],device_id))
            conn.commit()
        cur.execute("SELECT email_enabled,sms_enabled FROM device_table WHERE device_name=%s", (device_id,))
        row = cur.fetchone()
        return jsonify({k:bool(v) for k,v in row.items()})
    finally:
        cur.close(); conn.close()


def handle_reading(dev, payload):
    """Parse incoming MQTT payload and store into sensor_datanew."""
    ch_count, temps, neutral_val, r1, r2, ext_temp, ext_rh, int_temp, int_rh = _parse_channel_payload(payload, dev, registered_channel_count(dev))
    if registered_channel_count(dev) != ch_count:
        raise ValueError(f"Registered channel count does not match payload ({ch_count})")
    threshold = get_threshold(dev)
    insert_sensor_datanew(
        dev, ch_count, temps, neutral_val, r1, r2, ext_temp, ext_rh, threshold, int_temp, int_rh
    )
    try:
        maybe_raise_alert(dev, dict(zip(TEMP_COLUMNS[:ch_count-1] + ["N"], temps + [neutral_val])), threshold)
    except Exception as exc:
        print("[notification] alert processing failed:", type(exc).__name__)
    save_device_status(dev, "online")
    print(f"[mqtt -> sensor_datanew] {dev} ({ch_count}ch): T1={temps[0]} N={neutral_val} "
          f"SHTC3={int_temp}C/{int_rh}% AM2305B={ext_temp}C/{ext_rh}%")


def on_message(client, userdata, msg):
    try:
        dev = get_device_from_topic(msg.topic)

        if not dev or dev not in registered_devices:
            return

        payload = msg.payload.decode("utf-8").strip()

        print(f"[MQTT RAW] {msg.topic}: {payload!r}")

        # ---- Handle Threshold Acknowledgement ----
        if "thresholdTempForAlert is updated" in payload:
            if not msg.retain:
                updated_threshold = payload.rstrip("}").split(":")[-1].strip()

                print(
                    f"[MQTT ACK] {dev} | "
                    f"Threshold successfully updated to {updated_threshold}°C"
                )

            return

        # ---- Handle Online / Offline Status ----
        status = re.fullmatch(
            r"\{([^:]+):(online|offline)\}",
            payload,
            re.IGNORECASE
        )

        if status:
            if status.group(1) == dev:
                if status.group(2).lower() == "offline" or not msg.retain:
                    save_device_status(dev, status.group(2).lower())

            return

        # ---- Ignore Retained Sensor Data ----
        if msg.retain:
            return

        # ---- Process Live Sensor Readings ----
        handle_reading(dev, payload)

    except Exception as e:
        print(f"[mqtt] on_message error: {e!r}")


def connect_mqtt():
    global mqtt_client

    def on_connect(client, userdata, flags, rc):
        if rc != 0:
            print(f"[mqtt] connect failed rc={rc}")
            return
        devices = get_registered_devices()
        registered_devices.clear()
        registered_devices.update(devices)
        print(f"[mqtt] connected - devices: {sorted(devices)}")
        for d in sorted(devices):
            for topic in get_device_topics(d):
                client.subscribe(topic, qos=0)

    def on_disconnect(client, userdata, rc):
        print(f"[mqtt] disconnected rc={rc}; will auto-reconnect")

    client = mqtt.Client()
    client.username_pw_set(MQTT_USER, MQTT_PASS)
    client.on_connect = on_connect
    client.on_disconnect = on_disconnect
    client.on_message = on_message
    client.reconnect_delay_set(min_delay=2, max_delay=60)
    mqtt_client = client

    try:
        print(f"[mqtt] connecting to {MQTT_BROKER}:{MQTT_PORT} ...")
        client.connect_async(MQTT_BROKER, MQTT_PORT, keepalive=60)
        client.loop_start()
    except Exception as e:
        print(f"[mqtt] connection error: {e}")
    return client


# ---------------------------------------------------------------------
# Auth routes
# ---------------------------------------------------------------------
@app.route("/", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        data = _request_data()
        email = (data.get("email") or "").strip().lower()
        password = data.get("password") or ""
        if not email or not password:
            return jsonify({"status": "error", "message": "Email and password are required"}), 400

        conn = connect_db()
        cursor = conn.cursor(dictionary=True)
        try:
            cursor.execute("SELECT * FROM user_table WHERE email=%s", (email,))
            user = cursor.fetchone()
            if not user or not _verify_password(user, password, cursor, conn):
                return jsonify({"status": "error", "message": "Invalid email or password"}), 401

            if not user.get("is_admin") and not has_access(email):
                return jsonify({"status": "error",
                                "message": "Your access has been revoked. Contact your company admin."}), 403

            cursor.execute("UPDATE user_table SET is_active=1 WHERE email=%s", (email,))
            conn.commit()
            session.clear()
            session["email"] = email
            return jsonify({"status": "success", "redirect_url": url_for("dashboard")})
        finally:
            cursor.close()
            conn.close()

    if session.get("email"):
        return redirect(url_for("dashboard"))
    try:
        return render_template("login.html")
    except TemplateNotFound:
        return "login.html missing from templates/.", 500


def _verify_password(user, entered, cursor, conn):
    stored = user.get("password")
    if not stored:
        return False
    looks_hashed = isinstance(stored, str) and stored.count("$") >= 2 and ":" in stored.split("$")[0]
    if looks_hashed:
        return check_password_hash(stored, entered)
    if str(stored) == entered:
        try:
            cursor.execute("UPDATE user_table SET password=%s WHERE email=%s",
                           (generate_password_hash(entered), user.get("email")))
            conn.commit()
            print(f"[auth] upgraded plain-text password to hash for {user.get('email')}")
        except Exception as e:
            print(f"[auth] password upgrade failed: {e}")
        return True
    return False


@app.route("/signup", methods=["POST"])
def signup():
    data = _request_data()
    company = (data.get("full_name") or data.get("company_name") or data.get("name") or "").strip()
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    if not company or not email or not password:
        return jsonify({"status": "error", "message": "Company, email and password are required"}), 400

    conn = connect_db()
    cursor = conn.cursor(dictionary=True)
    try:
        cursor.execute("SELECT id FROM user_table WHERE email=%s", (email,))
        if cursor.fetchone():
            return jsonify({"status": "error",
                            "message": "An account with this email already exists. Please log in."}), 409

        # Only the very first user in user_table becomes global admin (is_admin = 1)
        cursor.execute("SELECT COUNT(*) AS total_users FROM user_table")
        count_row = cursor.fetchone()
        is_first_admin = (count_row["total_users"] == 0)

        canonical_company = None

        # 1) Email already granted access (added on the admin page) -> use that company.
        cursor.execute("""SELECT company_name FROM companies_email
                          WHERE LOWER(TRIM(email_id))=LOWER(TRIM(%s)) LIMIT 1""", (email,))
        grant = cursor.fetchone()
        if grant:
            canonical_company = grant["company_name"]
        else:
            # 2) Otherwise check if company exists in device_table or use entered company name
            cursor.execute("""SELECT company_name FROM device_table
                              WHERE LOWER(TRIM(company_name))=LOWER(TRIM(%s)) LIMIT 1""", (company,))
            devc = cursor.fetchone()
            canonical_company = devc["company_name"] if devc else company
               
      
        cursor.execute("""INSERT INTO user_table (company_name, email, password, is_active, is_admin)
                          VALUES (%s,%s,%s,%s,%s)""",
                       (canonical_company, email, generate_password_hash(password),
                        0, 1 if is_first_admin else 0))

        cursor.execute("""INSERT INTO companies_email (company_name, email_id)
                          SELECT %s, %s FROM DUAL WHERE NOT EXISTS (
                              SELECT 1 FROM companies_email
                              WHERE LOWER(TRIM(company_name))=LOWER(TRIM(%s))
                                AND LOWER(TRIM(email_id))=LOWER(TRIM(%s)))""",
                       (canonical_company, email, canonical_company, email))
        conn.commit()
        return jsonify({"status": "success"})
    except mysql.connector.Error as e:
        print(f"[signup] error: {e}")
        return jsonify({"status": "error", "message": "Could not create account"}), 500
    finally:
        cursor.close()
        conn.close()

@app.route("/logout", methods=["GET", "POST"])
def logout():
    session.clear()
    return redirect(url_for("login"))


# ---------------------------------------------------------------------
# Dashboard
# ---------------------------------------------------------------------
@app.route("/dashboard")
def dashboard():
    email = session.get("email")
    if not email:
        return redirect(url_for("login"))
    if not is_admin(email) and not has_access(email):
        session.clear()
        return redirect(url_for("login"))

    _, company_name = get_user_company()
    try:
        return render_template(
            "main_dashboard.html",
            user_email=email,
            company_name=company_name or "Company",
            is_admin=is_admin(email),
        )
    except TemplateNotFound:
        return "main_dashboard.html missing from templates/.", 500

@app.route("/device/<device_id>")
def device_detail(device_id):
    email = session.get("email")
    if not email:
        return redirect(url_for("login"))
    if not is_admin(email) and not has_access(email):
        session.clear()
        return redirect(url_for("login"))

    devs = visible_devices(email)
    valid_names = [d["device_name"] for d in devs]
    if not valid_names:
        return redirect(url_for("dashboard"))

    target_device = device_id.strip()
    if target_device not in valid_names:
        return redirect(url_for("dashboard"))

    try:
        return render_template(
            "index.html",
            user_email=email,
            is_admin=is_admin(email),
            device_id=target_device,
        )
    except TemplateNotFound:
        return "index.html missing from templates/.", 500

def visible_devices(email):
    admin = is_admin(email)
    conn = connect_db()
    cursor = conn.cursor(dictionary=True)
    try:
        cursor.execute("SELECT company_name FROM user_table WHERE email=%s", (email,))
        row = cursor.fetchone()
        company = row["company_name"] if row else None

        if admin and not company:
            cursor.execute("""SELECT company_name, device_name, device_type, device_location, device_unit,
                                     graph_duration, threshold
                              FROM device_table
                              WHERE is_active=1
                              ORDER BY company_name, device_name""")
        else:
            if not company:
                return []
            cursor.execute("""SELECT company_name, device_name, device_type, device_location, device_unit,
                                     graph_duration, threshold
                              FROM device_table
                              WHERE LOWER(TRIM(company_name))=LOWER(TRIM(%s)) AND is_active=1
                              ORDER BY device_name""", (company,))
        return cursor.fetchall()
    finally:
        cursor.close()
        conn.close()

@app.route("/api/history", methods=["GET"])
def api_history():

    email = session.get("email")

    if not email:
        return jsonify({
            "error": "Login required"
        }), 401

    device_id = request.args.get("device", "").strip()
    start_date = request.args.get("start", "")
    end_date = request.args.get("end", "")

    # Verify device access
    allowed_devices = {
        d["device_name"]: d
        for d in visible_devices(email)
    }

    if device_id not in allowed_devices:
        return jsonify({
            "error": "Device not found"
        }), 404

    # Validate selected dates
    try:
        start = datetime.datetime.strptime(
            start_date, "%Y-%m-%d"
        )

        end = datetime.datetime.strptime(
            end_date, "%Y-%m-%d"
        ) + datetime.timedelta(days=1)

    except ValueError:
        return jsonify({
            "error": "Invalid date format"
        }), 400

    days = (end - start).days

    if days <= 0 or days > 90:
        return jsonify({
            "error": "Select a valid range of 1 to 90 days"
        }), 400

    # Device channel configuration
    meta = allowed_devices[device_id]

    channel_count = int(
        meta.get("device_type") or 4
    )

    if channel_count not in SUPPORTED_CHANNELS:
        return jsonify({
            "error": "Unsupported channel configuration"
        }), 400

    keys = TEMP_COLUMNS[:channel_count - 1] + ["N"]

    columns = ", ".join(keys)

    conn = connect_db()
    cursor = conn.cursor(dictionary=True)

    try:
        cursor.execute(
            f"""
            SELECT timestamp, {columns}, threshold
            FROM sensor_datanew
            WHERE device_id = %s
              AND timestamp >= %s
              AND timestamp < %s
            ORDER BY timestamp ASC
            """,
            (device_id, start, end)
        )

        rows = cursor.fetchall()

    finally:
        cursor.close()
        conn.close()

    history = [
        {
            "t": row["timestamp"].strftime(
                "%Y-%m-%d %H:%M:%S"
            ),
            **{
                key: _to_float(row.get(key))
                for key in keys
            },
            "threshold": row.get("threshold")
        }
        for row in rows
    ]

    return jsonify({
        "device_id": device_id,
        "start": start_date,
        "end": end_date,
        "days": days,
        "channels_count": channel_count,
        "keys": keys,
        "threshold": get_threshold(device_id),
        "total_readings": len(history),
        "history": history
    })

@app.route("/api/device")
def api_device():
    email = session.get("email")

    if not email:
        return jsonify({"status": "error", "message": "Login required"}), 401

    devices = visible_devices(email)
    if not devices:
        return jsonify({
            "company_name": get_user_company()[1] or "Company",
            "devices": [],
            "company_devices": [],
            "channels": [],
            "history": [],
            "environment": {"fitted": False},
            "no_device": True
        })

    # Sync MQTT subscriptions for any newly added devices
    current_devs = get_registered_devices()
    new_devs = current_devs - registered_devices
    for nd in new_devs:
        subscribe_device(nd)

    names = [d["device_name"] for d in devices]
    requested = (request.args.get("device") or "").strip()
    device_id = requested if requested in names else names[0]
    meta = next((d for d in devices if d["device_name"] == device_id), devices[0])

    since = (datetime.datetime.now() - datetime.timedelta(days=1)).strftime("%Y-%m-%d %H:%M:%S")
    now_dt = datetime.datetime.now()
    today_start = now_dt.replace(hour=0, minute=0, second=0, microsecond=0).strftime("%Y-%m-%d %H:%M:%S")
    now_str = now_dt.strftime("%Y-%m-%d %H:%M:%S")
    select_cols = ", ".join(["timestamp", "channel_count"] + TEMP_COLUMNS + [
        "N", "R1", "R2", "int_temp", "int_rh", "ext_temp", "ext_rh", "threshold"
    ])
    conn = connect_db()
    cursor = conn.cursor(dictionary=True)
    try:
        cursor.execute(
            f"""SELECT {select_cols}
                FROM sensor_datanew
                WHERE device_id=%s AND timestamp>=%s AND timestamp<=%s
                ORDER BY timestamp ASC""", (device_id, today_start, now_str))
        rows = cursor.fetchall()
    finally:
        cursor.close()
        conn.close()

    def ts_str(v):
        return v.strftime("%Y-%m-%d %H:%M:%S") if isinstance(v, datetime.datetime) else (str(v) if v else "")

    valid = len(rows)
    coverage = min(valid / EXPECTED_PER_DAY * 100, 100.0) if EXPECTED_PER_DAY else None
    latest = rows[-1] if rows else None

    threshold = meta.get("threshold")
    if threshold is None and latest:
        threshold = latest.get("threshold")
    if threshold is None:
        threshold = DEFAULT_THRESHOLD

    active_ch = int(latest["channel_count"]) if (latest and latest.get("channel_count")) else int(meta.get("device_type") or 4)
    active_keys = TEMP_COLUMNS[:active_ch - 1] + ["N"]

    custom_names = get_channel_names(device_id)
    channels = []
    for key in active_keys:
        val = _to_float(latest[key]) if latest else None
        state = ("missing" if val is None
                 else ("high" if threshold is not None and val >= float(threshold) else "normal"))
        default_label = "Neutral" if key == "N" else f"Channel {key[1:]}"
        label = custom_names.get(key) or default_label
        channels.append({"key": key, "label": label, "default_label": default_label,
                         "custom": key in custom_names, "value": val, "state": state})

    history = [
        {
            "t": ts_str(r["timestamp"])[11:16],
            **{k: _to_float(r[k]) for k in active_keys},
        }
        for r in rows
    ]

    def sensor_environment(temp_key, rh_key, sensor):
        def pair(row):
            t, rh = _to_float(row.get(temp_key)), _to_float(row.get(rh_key))
            # Preserve received zero values; only missing or invalid readings are unavailable.
            if t is None or rh is None or not math.isfinite(t) or not math.isfinite(rh) or not 0 <= rh <= 100:
                return None, None
            return t, rh
        t, rh = pair(latest or {})
        hist = []
        for row in rows:
            x, y = pair(row)
            hist.append({"t": ts_str(row["timestamp"])[11:16], "temp": x, "rh": y, "dew": dew_point(x, y)})
        result = {"sensor": sensor, "fitted": t is not None, "temperature": t, "humidity": rh, "dew_point": dew_point(t, rh), "history": hist}
        for key in ("temp", "rh", "dew"):
            vals = [r[key] for r in hist if r[key] is not None]
            result[key + "_min"] = min(vals) if vals else None
            result[key + "_max"] = max(vals) if vals else None
        return result

    internal = sensor_environment("int_temp", "int_rh", "SHTC3")
    external = sensor_environment("ext_temp", "ext_rh", "AM2305B")
    environment = {**external, "internal": internal, "external": external}

    relays = {
        "R1": _to_float(latest["R1"]) if latest else None,
        "R2": _to_float(latest["R2"]) if latest else None,
    }

    company_name = meta.get("company_name")
    if not company_name:
        _, company_name = get_user_company()
    company_name = company_name or "Company"
    device_location = (meta.get("device_location") or "").strip() or None
    # Build summary cards for all devices belonging to this company
    company_devices = []
    conn = connect_db()
    cursor = conn.cursor(dictionary=True)
    try:
        for d_meta in devices:
            d_name = d_meta["device_name"]
            d_type = str(d_meta.get("device_type") or 4)
            d_loc = d_meta.get("device_location")
            d_thresh = d_meta.get("threshold") if d_meta.get("threshold") is not None else DEFAULT_THRESHOLD
            cursor.execute(
                f"""SELECT timestamp, channel_count, {', '.join(TEMP_COLUMNS)}, N
                    FROM sensor_datanew WHERE device_id=%s
                    ORDER BY timestamp DESC LIMIT 1""",
                (d_name,),
            )
            d_latest = cursor.fetchone()
            ch_cnt = (
                int(d_latest["channel_count"])
                if (d_latest and d_latest.get("channel_count"))
                else int(d_type)
            )
            keys = TEMP_COLUMNS[:ch_cnt - 1] + ["N"]
            vals = [_to_float(d_latest[k]) for k in keys] if d_latest else []
            valid_vals = [v for v in vals if v is not None]
            high_cnt = sum(1 for v in valid_vals if v >= float(d_thresh))
            missing_cnt = len(keys) - len(valid_vals)
            company_devices.append({
                "device_id": d_name,
                "device_type": d_type,
                "channels_count": ch_cnt,
                "reporting": len(valid_vals),
                "high_count": high_cnt,
                "missing_count": missing_cnt,
                "max_temp": max(valid_vals) if valid_vals else None,
                "threshold": _to_float(d_thresh),
                "last_update": ts_str(d_latest["timestamp"]) if d_latest else None,
            })
    finally:
        cursor.close()
        conn.close()

    return jsonify({
        "company_name": company_name,
        "device_location": device_location,
        "company_devices": company_devices,
        "device_id": device_id,
        "device_type": meta.get("device_type") or str(active_ch),
        "channels_count": active_ch,
        "relays": relays,
        "threshold": _to_float(threshold),
        "last_update": ts_str(latest["timestamp"]) if latest else None,
        "readings": {"valid": valid, "expected": EXPECTED_PER_DAY,
                     "coverage": coverage, "window": "last 24h"},
        "channels": channels,
        "history": history,
        "environment": environment,
        "devices": names,
        "selected_device": device_id,
        "source": "mqtt-mysql-sensor_datanew",
        "generated_at": str(datetime.datetime.now()),
    })
# ---------------------------------------------------------------------
# Admin routes
# ---------------------------------------------------------------------
@app.route("/admin", methods=["GET"])
def admin_page():
    email = session.get("email")

    if not email:
        return redirect(url_for("login"))

    _, user_company = get_user_company()

    admin = is_admin(email)

    if not admin and not has_access(email):
        return "Forbidden", 403

    requested_company = (
        request.args.get("company") or ""
    ).strip()

    if not admin:
        if not user_company:
            return "Company not found", 403

        if requested_company and (
            requested_company.lower()
            != user_company.strip().lower()
        ):
            return "Company access denied", 403

        prefill_company = user_company
    else:
        prefill_company = (
            requested_company or user_company or ""
        )

    try:
        return render_template(
            "admin.html",
            company_name=prefill_company,
            user_email=email,
            is_admin=admin,
        )

    except TemplateNotFound:
        return "admin.html missing from templates/.", 500


@app.route("/add_admin", methods=["POST"])
def add_admin():

    # ==========================================
    # LOGIN AND COMPANY ACCESS VALIDATION
    # ==========================================

    email = session.get("email")

    if not email:
        return jsonify(
            status="error",
            message="Login required"
        ), 401

    admin = is_admin(email)

    if not admin and not has_access(email):
        return jsonify(
            status="error",
            message="Access denied"
        ), 403

    data = request.get_json(silent=True) or {}

    company_name = (
        data.get("company_name") or ""
    ).strip()

    _, own_company = get_user_company()

    # Non-admin users must belong to a company
    if not admin and not own_company:
        return jsonify(
            status="error",
            message="Company not found"
        ), 403

    # Restrict company users to their own company
    if own_company:

        if company_name and (
            own_company.strip().lower()
            != company_name.lower()
        ):
            return jsonify(
                status="error",
                message="Company not accessible"
            ), 403

        company_name = own_company.strip()

    # ==========================================
    # DEVICE REGISTRATION DATA
    # ==========================================

    device_data = data.get("device_data")
    device_duration = data.get("device_duration")
    emails = data.get("emails") or []
    mobiles = data.get("mobiles") or []

    threshold_mode = (
        data.get("threshold_mode") or "individual"
    ).strip().lower()

    try:
        global_threshold = (
            int(data.get("global_threshold"))
            if data.get("global_threshold") not in (None, "")
            else None
        )
    except (TypeError, ValueError):
        global_threshold = None

    if not company_name or not device_data:
        return jsonify({
            "status": "error",
            "message": "Missing company name or device data"
        }), 400

    conn = connect_db()
    cursor = conn.cursor(dictionary=True)

    try:

        added, duplicates = [], []

        # ==========================================
        # REGISTER DEVICES
        # ==========================================

        for d in device_data:

            dtype = d.get("device_type")
            dname = (d.get("device_name") or "").strip()

            if (
                str(dtype) not in {"4", "12", "24"}
                or not is_intellitemp(dname)
            ):
                continue

            if threshold_mode == "global":
                threshold = global_threshold
            else:
                try:
                    threshold = (
                        int(d.get("threshold"))
                        if d.get("threshold") not in (None, "")
                        else None
                    )
                except (TypeError, ValueError):
                    threshold = None

            location = (
                d.get("location") or ""
            ).strip() or None

            # Check duplicate device
            cursor.execute(
                """
                SELECT company_name
                FROM device_table
                WHERE device_name=%s
                """,
                (dname,)
            )

            if cursor.fetchone():
                duplicates.append(dname)
                continue

            # Insert device
            cursor.execute(
                """
                INSERT INTO device_table
                (
                    company_name,
                    device_type,
                    device_name,
                    graph_duration,
                    threshold,
                    device_location
                )
                VALUES (%s,%s,%s,%s,%s,%s)
                """,
                (
                    company_name,
                    dtype,
                    dname,
                    device_duration,
                    threshold,
                    location
                )
            )

            # Initialize device status
            cursor.execute(
                """
                INSERT INTO device_status
                (
                    device_id,
                    device_status,
                    last_update
                )
                VALUES (%s,'offline',NOW())
                """,
                (dname,)
            )

            added.append(dname)

        # ==========================================
        # REGISTER COMPANY EMAILS
        # ==========================================

        for em in emails:

            em = (em or "").strip()

            if not em:
                continue

            cursor.execute(
                """
                INSERT INTO companies_email
                (company_name, email_id)

                SELECT %s, %s FROM DUAL

                WHERE NOT EXISTS (
                    SELECT 1 FROM companies_email

                    WHERE LOWER(TRIM(company_name))
                        = LOWER(TRIM(%s))

                    AND LOWER(TRIM(email_id))
                        = LOWER(TRIM(%s))
                )
                """,
                (
                    company_name,
                    em,
                    company_name,
                    em
                )
            )

        # ==========================================
        # REGISTER COMPANY MOBILE NUMBERS
        # ==========================================

        for mob in mobiles:

            mob = (mob or "").strip()

            if not mob:
                continue

            cursor.execute(
                """
                INSERT INTO companies_phone
                (company_name, mobile_number)

                SELECT %s, %s FROM DUAL

                WHERE NOT EXISTS (
                    SELECT 1 FROM companies_phone

                    WHERE LOWER(TRIM(company_name))
                        = LOWER(TRIM(%s))

                    AND TRIM(mobile_number)
                        = TRIM(%s)
                )
                """,
                (
                    company_name,
                    mob,
                    company_name,
                    mob
                )
            )

        conn.commit()

        # ==========================================
        # SUBSCRIBE NEW DEVICES TO MQTT
        # ==========================================

        for dname in added:

            try:
                subscribe_device(dname)

            except Exception as e:
                print(
                    f"[mqtt] subscribe after register "
                    f"failed for {dname}: {e}"
                )

        # ==========================================
        # RETURN REGISTRATION RESPONSE
        # ==========================================

        if duplicates and not added:

            return jsonify({
                "status": "error",
                "message": (
                    "Already registered: "
                    + ", ".join(duplicates)
                )
            }), 409

        msg = (
            f"{len(added)} device(s) "
            "registered successfully!"
        )

        if duplicates:
            msg += (
                " Skipped (already registered): "
                + ", ".join(duplicates)
            )

        return jsonify({
            "status": "success",
            "message": msg,
            "added": len(added),
            "duplicates": duplicates
        })

    except mysql.connector.Error as e:

        conn.rollback()

        print(f"[db] device registration error: {e}")

        return jsonify({
            "status": "error",
            "message": "Database error during device registration"
        }), 500

    finally:

        cursor.close()
        conn.close()

@app.route("/delete_device/<device_name>", methods=["DELETE"])
def delete_device(device_name):

    # Check user login
    email = session.get("email")

    if not email:
        return jsonify({
            "success": False,
            "message": "Unauthorized"
        }), 401

    # Check company access
    if not is_admin(email) and not has_access(email):
        return jsonify({
            "success": False,
            "message": "Access denied"
        }), 403

    # Check whether the device belongs to the user's company
    allowed_devices = {
        d["device_name"]
        for d in visible_devices(email)
    }

    if device_name not in allowed_devices:
        return jsonify({
            "success": False,
            "message": "Device access denied"
        }), 403

    # Existing device deletion logic
    conn = connect_db()
    cursor = conn.cursor()

    try:
        conn.start_transaction()

        cursor.execute(
            "DELETE FROM device_table WHERE device_name=%s",
            (device_name,)
        )

        cursor.execute(
            "DELETE FROM device_status WHERE device_id=%s",
            (device_name,)
        )

        cursor.execute(
            "DELETE FROM sensor_datanew WHERE device_id=%s",
            (device_name,)
        )

        cursor.execute(
            "DELETE FROM channel_names WHERE device_id=%s",
            (device_name,)
        )

        conn.commit()

        unsubscribe_device(device_name)

        return jsonify({"success": True}), 200

    except Exception as e:
        conn.rollback()

        print(f"[db] Delete device error: {e}")

        return jsonify({
            "success": False,
            "message": "Failed to delete device"
        }), 500

    finally:
        cursor.close()
        conn.close()

# ---------------------------------------------------------------------
# Error handler & startup
# ---------------------------------------------------------------------
@app.errorhandler(TemplateNotFound)
def handle_template_not_found(e):
    name = getattr(e, "name", "unknown")
    return f"Template '{name}' not found in templates/.", 500


try:
    ensure_database()
    create_tables()
except Exception as e:
    print(f"[db] startup warning: {e}")
    print(f"[db] If your MySQL user may not create databases, create it once with: "
          f"CREATE DATABASE `{db_config['database']}` CHARACTER SET utf8mb4;  (or run schema.sql)")

if START_MQTT:
    try:
        connect_mqtt()
        print("MQTT enabled: subscribing to registered devices only.")
    except Exception as e:
        print(f"MQTT startup skipped: {e}")
else:
    print("MQTT disabled (START_MQTT=0): UI runs without the broker.")


if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=5000,
        debug=True,
        use_reloader=False
    )