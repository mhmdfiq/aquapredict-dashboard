"""Small same-origin API for the AquaPredict desktop dashboard prototype."""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen

BASE_DIR = Path(__file__).resolve().parent
OPENWEATHER_API_BASE = "https://api.openweathermap.org/data/2.5"
OPENWEATHER_CITY = "Rawang,MY"
HTTP_TIMEOUT_SECONDS = 12
USER_AGENT = "AquaPredict-FYP/1.0"

_firebase_db = None
_firebase_error = None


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
        return _firebase_db
    except Exception as error:
        _firebase_error = f"Firebase initialization failed: {error}"
        raise RuntimeError(_firebase_error) from error


def openweather_payload(endpoint):
    """Fetch and decode one OpenWeather API response."""
    api_key = os.environ.get("OPENWEATHER_API_KEY")
    if not api_key:
        raise ValueError("OPENWEATHER_API_KEY is not configured.")

    query = urlencode({
        "q": OPENWEATHER_CITY,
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
        return json.loads(response.read().decode("utf-8"))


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

    try:
        temperature = round(float(main["temp"]), 1)
        humidity = int(main["humidity"])
        wind_speed_kmh = round(float(wind.get("speed", 0)) * 3.6, 1)
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError("OpenWeather returned incomplete current-weather data.") from error

    condition = conditions[0] if conditions else {}

    return {
        "location": payload.get("name", "Rawang"),
        "temperature": temperature,
        "description": condition.get("description", "Conditions unavailable").capitalize(),
        "humidity": humidity,
        "wind_speed_kmh": wind_speed_kmh,
        "icon": condition.get("icon", ""),
    }


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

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
        if path == "/api/current-weather":
            try:
                self.send_json(200, get_current_weather())
            except (HTTPError, URLError, TimeoutError, ValueError) as error:
                self.send_json(
                    502,
                    {"error": f"Current weather is temporarily unavailable: {error}"},
                )
            return

        if path == "/api/forecast":
            try:
                self.send_json(200, get_forecast())
            except (HTTPError, URLError, TimeoutError, ValueError) as error:
                self.send_json(
                    502,
                    {"error": f"Forecast is temporarily unavailable: {error}"},
                )
            return
        super().do_GET()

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
