"""Small same-origin API for the AquaPredict desktop dashboard prototype."""
from __future__ import annotations

import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

BASE_DIR = Path(__file__).resolve().parent
_firebase_db = None
_firebase_error = None


def firebase_db():
    global _firebase_db, _firebase_error
    if _firebase_db is not None:
        return _firebase_db
    if _firebase_error is not None:
        raise RuntimeError(_firebase_error)
    database_url = os.environ.get("FIREBASE_DATABASE_URL")
    credential_path = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
    if not database_url or not credential_path:
        _firebase_error = "Set FIREBASE_DATABASE_URL and GOOGLE_APPLICATION_CREDENTIALS in the server environment."
        raise RuntimeError(_firebase_error)
    try:
        import firebase_admin
        from firebase_admin import credentials, db

        if not firebase_admin._apps:
            firebase_admin.initialize_app(credentials.Certificate(credential_path), {"databaseURL": database_url})
        _firebase_db = db
        return _firebase_db
    except Exception as error:
        _firebase_error = f"Firebase initialization failed: {error}"
        raise RuntimeError(_firebase_error) from error


def get_forecast():
    url = "https://api.data.gov.my/weather/forecast?contains=Gombak%40location__location_name&limit=5"
    request = Request(url, headers={"Accept": "application/json", "User-Agent": "AquaPredict-FYP/1.0"})
    with urlopen(request, timeout=12) as response:
        payload = json.loads(response.read().decode("utf-8"))
    return payload if isinstance(payload, list) else []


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
                        self.send_json(404, {"error": "No latest reading is stored in Firebase."})
                    else:
                        self.send_json(200, data)
                else:
                    data = db.reference("/readings").order_by_child("timestamp_MYT").limit_to_last(100).get()
                    self.send_json(200, data or {})
            except Exception as error:
                self.send_json(503, {"error": str(error)})
            return
        if path == "/api/forecast":
            try:
                self.send_json(200, get_forecast())
            except (HTTPError, URLError, TimeoutError, ValueError) as error:
                self.send_json(502, {"error": f"Forecast is temporarily unavailable: {error}"})
            return
        super().do_GET()

    def log_message(self, format, *args):
        print(f"{self.log_date_time_string()} {self.address_string()} {format % args}")


if __name__ == "__main__":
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
