"""Small same-origin API for the AquaPredict desktop dashboard prototype."""
from __future__ import annotations

import json
import os
import threading
import time
import uuid
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen

BASE_DIR = Path(__file__).resolve().parent
OPENWEATHER_API_BASE = "https://api.openweathermap.org/data/2.5"
OPENWEATHER_LATITUDE = 3.2976
OPENWEATHER_LONGITUDE = 101.6238
HTTP_TIMEOUT_SECONDS = 12
USER_AGENT = "AquaPredict-FYP/1.0"
OPENWEATHER_CACHE_SECONDS = 600

_firebase_db = None
_firebase_error = None
_openweather_cache = {}
_openweather_cache_lock = threading.Lock()
_firebase_listener = None
_firebase_listener_lock = threading.Lock()
_high_risk_state_lock = threading.Lock()


def firebase_db():
    """Return the initialized Firebase Realtime Database client."""
    global _firebase_db, _firebase_error
    if _firebase_db is not None:
        return _firebase_db
    if _firebase_error is not None:
        raise RuntimeError(_firebase_error)
    database_url = os.environ.get("FIREBASE_DATABASE_URL")
    credential_path = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
    if not database_url or not credential_path:
        _firebase_error = (
            "Set FIREBASE_DATABASE_URL and GOOGLE_APPLICATION_CREDENTIALS "
            "in the server environment."
        )
        raise RuntimeError(_firebase_error)
    try:
        import firebase_admin
        from firebase_admin import credentials, db

        if not firebase_admin._apps:
            firebase_admin.initialize_app(
                credentials.Certificate(credential_path),
                {"databaseURL": database_url},
            )
        _firebase_db = db
        _start_high_risk_listener(db)
        return _firebase_db
    except Exception as error:
        _firebase_error = f"Firebase initialization failed: {error}"
        raise RuntimeError(_firebase_error) from error


def openweather_payload(endpoint):
    """Fetch and decode one OpenWeather API response."""
    with _openweather_cache_lock:
        cached = _openweather_cache.get(endpoint)
        now = time.monotonic()
        if cached and now - cached[0] < OPENWEATHER_CACHE_SECONDS:
            return cached[1]

    api_key = os.environ.get("OPENWEATHER_API_KEY", "").strip()
    if not api_key:
        raise ValueError("OPENWEATHER_API_KEY is not configured.")

    query = urlencode({
        "lat": OPENWEATHER_LATITUDE,
        "lon": OPENWEATHER_LONGITUDE,
        "units": "metric",
        "appid": api_key,
    })
    request = Request(
        f"{OPENWEATHER_API_BASE}/{endpoint}?{query}",
        headers={
            "Accept": "application/json",
            "User-Agent": USER_AGENT,
        },
    )

    with urlopen(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
        payload = json.loads(response.read().decode("utf-8"))
    with _openweather_cache_lock:
        _openweather_cache[endpoint] = (time.monotonic(), payload)
    return payload


def get_forecast():
    """Return daily weather and rainfall summaries for the monitoring area."""
    payload = openweather_payload("forecast")
    forecasts = payload.get("list") if isinstance(payload, dict) else None
    if not isinstance(forecasts, list):
        raise ValueError("OpenWeather returned an unexpected forecast response.")

    timezone_offset = int(payload.get("city", {}).get("timezone", 0))
    days = {}

    for item in forecasts:
        timestamp = item.get("dt")
        if timestamp is None:
            continue

        date = datetime.fromtimestamp(
            int(timestamp) + timezone_offset,
            tz=timezone.utc,
        ).strftime("%Y-%m-%d")

        main = item.get("main") or {}
        try:
            min_temp = float(main["temp_min"])
            max_temp = float(main["temp_max"])
        except (KeyError, TypeError, ValueError):
            continue

        weather = item.get("weather") or [{}]
        description = weather[0].get("description", "Forecast unavailable")

        day = days.setdefault(date, {
            "min_temps": [],
            "max_temps": [],
            "humidities": [],
            "descriptions": [],
            "rainfall_mm": [],
            "rain_probabilities": [],
        })
        day["min_temps"].append(min_temp)
        day["max_temps"].append(max_temp)
        humidity = main.get("humidity")
        if humidity is not None:
            try:
                day["humidities"].append(float(humidity))
            except (TypeError, ValueError):
                pass

        rain = item.get("rain") or {}
        try:
            day["rainfall_mm"].append(float(rain.get("3h", 0)))
        except (TypeError, ValueError):
            day["rainfall_mm"].append(0.0)
        try:
            probability = min(max(float(item.get("pop", 0)), 0.0), 1.0)
        except (TypeError, ValueError):
            probability = 0.0
        day["rain_probabilities"].append(probability)
        day["descriptions"].append(description)

    records = []
    for date in sorted(days)[:5]:
        day = days[date]
        descriptions = day["descriptions"]
        summary = max(
            dict.fromkeys(descriptions),
            key=descriptions.count,
            default="Forecast unavailable",
        )

        records.append({
            "date": date,
            "summary_forecast": summary,
            "summary_when": "Daily summary",
            "min_temp": round(min(day["min_temps"]), 1),
            "max_temp": round(max(day["max_temps"]), 1),
            "rainfall_mm": round(sum(day["rainfall_mm"]), 1),
            "rain_probability_pct": round(max(day["rain_probabilities"], default=0.0) * 100),
            "humidity": (
                round(sum(day["humidities"]) / len(day["humidities"]))
                if day["humidities"]
                else None
            ),
        })

    return records


def get_current_weather():
    """Return current conditions in the dashboard's display units."""
    payload = openweather_payload("weather")
    main = payload.get("main") or {}
    wind = payload.get("wind") or {}
    conditions = payload.get("weather") or [{}]
    rain = payload.get("rain") or {}
    if not isinstance(rain, dict):
        rain = {}

    try:
        temperature = round(float(main["temp"]), 1)
        humidity = int(main["humidity"])
        wind_speed_kmh = round(float(wind.get("speed", 0)) * 3.6, 1)
        rainfall_last_hour_mm = max(0.0, float(rain.get("1h", 0)))
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError("OpenWeather returned incomplete current-weather data.") from error

    condition = conditions[0] if conditions else {}
    observed_at = None
    if payload.get("dt") is not None:
        try:
            observed_at = datetime.fromtimestamp(
                int(payload["dt"]),
                tz=timezone.utc,
            ).isoformat()
        except (TypeError, ValueError, OSError):
            pass

    return {
        "location": "Taman Rimba Templer, Rawang",
        "observed_at": observed_at,
        "temperature": temperature,
        "description": condition.get("description", "Conditions unavailable").capitalize(),
        "humidity": humidity,
        "wind_speed_kmh": wind_speed_kmh,
        "rainfall_last_hour_mm": round(rainfall_last_hour_mm, 1),
        "icon": condition.get("icon", ""),
    }


def openweather_error_message(error, data_name):
    """Return a safe message without echoing the request URL or API key."""
    if isinstance(error, HTTPError):
        if error.code == 401:
            return "OpenWeather rejected the server API key. Check OPENWEATHER_API_KEY is active."
        if error.code == 429:
            return "OpenWeather request limit reached. Try again later."
        return f"OpenWeather {data_name} request failed (HTTP {error.code})."
    if isinstance(error, ValueError) and "not configured" in str(error):
        return str(error)
    if isinstance(error, ValueError):
        return f"OpenWeather returned unexpected {data_name} data."
    return f"OpenWeather {data_name} is temporarily unreachable. Try again shortly."



def _is_high_risk(latest):
    """Treat a HIGH device warning or model prediction as an alert condition."""
    return any(
        str(latest.get(field, "")).strip().upper() == "HIGH"
        for field in ("device_risk", "predicted_risk")
    )


def _send_high_risk_notification():
    """Send one urgent FCM topic message to subscribed AquaPredict installs."""
    from firebase_admin import messaging

    message = messaging.Message(
        topic="aquapredict-high-risk",
        notification=messaging.Notification(
            title="AquaPredict high risk alert",
            body=(
                "High water surge risk detected at Taman Rimba Templer. "
                "Stay clear of the waterline and move to higher ground."
            ),
        ),
        android=messaging.AndroidConfig(
            priority="high",
            notification=messaging.AndroidNotification(
                channel_id="aqua_high_risk",
            ),
        ),
    )
    messaging.send(message)


def _on_latest_changed(event):
    """Send an alert only when the latest reading enters HIGH risk."""
    latest = event.data
    if not isinstance(latest, dict):
        return

    is_high = _is_high_risk(latest)
    try:
        with _high_risk_state_lock:
            state_ref = _firebase_db.reference("/notification_state/high_risk")
            was_high = state_ref.get() is True
            if is_high and not was_high:
                _send_high_risk_notification()
            state_ref.set(is_high)
    except Exception as error:
        print(f"High risk FCM notification failed: {error}")


def _start_high_risk_listener(db):
    """Watch Firebase latest readings for a transition into HIGH risk."""
    global _firebase_listener
    with _firebase_listener_lock:
        if _firebase_listener is not None:
            return
        try:
            _firebase_listener = db.reference("/latest").listen(
                _on_latest_changed
            )
            print("High risk Firebase notification listener started.")
        except Exception as error:
            print(f"Could not start high risk Firebase listener: {error}")


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def end_headers(self):
        if urlparse(self.path).path in ("/", "/index.html", "/app.js", "/calibration.html"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        """Serve API responses and fall back to static dashboard files."""
        path = urlparse(self.path).path
        if path == "/api/health":
            # Keep the platform health check shallow. Firebase secrets are
            # added after the initial service is created on Render; /api/latest
            # is the endpoint that verifies Firebase credentials and access.
            self.send_json(200, {"status": "ok"})
            return
        if path in ("/api/latest", "/api/history"):
            try:
                db = firebase_db()
                if path == "/api/latest":
                    data = db.reference("/latest").get()
                    if data is None:
                        self.send_json(
                            404,
                            {"error": "No latest reading is stored in Firebase."},
                        )
                    else:
                        self.send_json(200, data)
                else:
                    data = (
                        db.reference("/readings")
                        .order_by_child("timestamp_MYT")
                        .limit_to_last(100)
                        .get()
                    )
                    self.send_json(200, data or {})
            except Exception as error:
                self.send_json(503, {"error": str(error)})
            return
        if path == "/api/calibration":
            try:
                request = firebase_db().reference("/settings/calibration_request").get()
                self.send_json(200, request or {})
            except Exception as error:
                self.send_json(503, {"error": str(error)})
            return
        if path == "/api/current-weather":
            try:
                self.send_json(200, get_current_weather())
            except (HTTPError, URLError, TimeoutError, ValueError) as error:
                self.send_json(
                    502,
                    {"error": openweather_error_message(error, "current weather")},
                )
            return

        if path == "/api/forecast":
            try:
                self.send_json(200, get_forecast())
            except (HTTPError, URLError, TimeoutError, ValueError) as error:
                self.send_json(
                    502,
                    {"error": openweather_error_message(error, "forecast")},
                )
            return
        super().do_GET()

    def do_POST(self):
        """Create an upstream reference-distance calibration request."""
        path = urlparse(self.path).path
        if path != "/api/calibration":
            self.send_json(404, {"error": "Not found."})
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > 4096:
                self.send_json(400, {"error": "Send one calibration value in centimetres."})
                return
            payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
            raw_distance = payload["reference_distance_cm"]
            if isinstance(raw_distance, bool):
                raise ValueError
            reference_distance_cm = float(raw_distance)
            if not 1.0 <= reference_distance_cm <= 500.0:
                raise ValueError
        except (UnicodeDecodeError, json.JSONDecodeError, KeyError, TypeError, ValueError):
            self.send_json(400, {"error": "Reference distance must be a number from 1 to 500 cm."})
            return

        request = {
            "request_id": uuid.uuid4().hex,
            "reference_distance_cm": round(reference_distance_cm, 2),
            "status": "pending",
            "requested_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
        try:
            firebase_db().reference("/settings/calibration_request").set(request)
            self.send_json(202, request)
        except Exception as error:
            self.send_json(503, {"error": str(error)})

    def log_message(self, format, *args):
        print(f"{self.log_date_time_string()} {self.address_string()} {format % args}")


def run_server():
    """Start the threaded dashboard server."""
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer((host, port), DashboardHandler)
    print(f"AquaPredict dashboard running at http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping dashboard server.")
    finally:
        server.server_close()


if __name__ == "__main__":
    run_server()
