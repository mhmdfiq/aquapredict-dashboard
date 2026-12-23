# AquaPredict desktop dashboard prototype

This is a separate HTML/CSS/JavaScript dashboard prototype based on the FYP wireframe. It includes Overview, Forecast, Risk & Alerts, Network Health, and History sections. The Python server serves the site and reads Firebase Realtime Database with the Admin SDK; the service-account key stays on the server and is never sent to the browser.

Weather comes from OpenWeather for the Taman Rimba Templer area. The site displays the current API rainfall amount for the last hour, daily forecast totals, and peak forecast rain probabilities. These are area estimates, not readings from a local rain gauge or JPS station. OpenWeather responses are cached for 10 minutes to reduce API requests.


## Project files

- `index.html` contains the dashboard shell and its page sections.
- `styles.css` contains the shared layout, components, page styles, and responsive rules.
- `app.js` handles navigation, API requests, rendering, charts, and history export.
- `server.py` serves the dashboard and provides the Firebase and OpenWeather API routes.
- `requirements.txt` and `render.yaml` define the Python dependency and Render deployment setup.

## Run locally on Ubuntu

Copy this folder into the Ubuntu project's `desktop-dashboard` directory, then from that directory run:

```bash
source ../.venv/bin/activate
pip install -r requirements.txt
export FIREBASE_DATABASE_URL='https://water-surge-fyp-default-rtdb.asia-southeast1.firebasedatabase.app'
export OPENWEATHER_API_KEY='your-openweather-api-key'
export GOOGLE_APPLICATION_CREDENTIALS="$HOME/.config/fyp-water-surge/water-surge-fyp-firebase-adminsdk-fbsvc-02473a73c0.json"
python server.py
```

Open `http://127.0.0.1:8000`. The existing Firebase rules can remain read/write restricted because Firebase access is performed by the server-side Admin SDK. The `/readings` history query uses the `timestamp_MYT` index already added to the database rules.

If Firebase is not configured or unavailable, the page shows clearly labeled preview data. Network health fields such as slave heartbeat and packet reliability are marked as unreported until the firmware stores those fields.

## Deploy on Render

The included `render.yaml` is configured for a free Render web service. Free services sleep after 15 minutes without traffic and can take about a minute to wake. Render supports custom domains and managed TLS; attach the Spaceship domain after the `onrender.com` address works.

1. Put only the files in this folder in a new private GitHub repository. Do not add the Firebase service-account JSON file, `.env`, or any credentials.
2. In Render, choose **New → Blueprint**, connect that repository, and deploy the `render.yaml` service.
3. In the Render service, open **Environment → Secret Files → Add file**. Name it `firebase-admin.json` and paste the contents of the Firebase Admin service-account JSON there. Render exposes it at `/etc/secrets/firebase-admin.json`.
4. In **Environment Variables**, set `FIREBASE_DATABASE_URL` to `https://water-surge-fyp-default-rtdb.asia-southeast1.firebasedatabase.app` and set `OPENWEATHER_API_KEY` to your OpenWeather API key. The Blueprint already points `GOOGLE_APPLICATION_CREDENTIALS` to the secret file path.
5. Deploy or redeploy, then open the assigned `onrender.com` URL. Confirm the latest Firebase reading appears before connecting a purchased domain.

The service-account file is kept in Render's secret-file storage and read only by the Python server. The browser never receives it. The platform health check only checks that the web server responds; `/api/latest` verifies Firebase after the secret file and URL are configured. If the dashboard should be private, add authentication before sharing the public URL; Firebase admin access allows the server to read the database even while client rules remain restricted.


## High-risk push notifications

The server watches Firebase Realtime Database `/latest`. When either `device_risk` or `predicted_risk` changes into `HIGH`, it sends an FCM notification to the `aquapredict-high-risk` topic. The Flutter Android app subscribes to this topic after notification permission is granted. The existing Firebase Admin service-account secret is used for both Realtime Database access and FCM; keep it in Render Secret Files and never include it in the app.

The Firebase listener must remain connected for background alerts. Render free web services can sleep when idle, which pauses this listener; reliable alerts while every app is closed require an always-on service or a Firebase Realtime Database trigger function.
