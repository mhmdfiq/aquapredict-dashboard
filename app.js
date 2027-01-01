/* Configuration and application state */
const API = {
  latest: "/api/latest",
  history: "/api/history",
  forecast: "/api/forecast",
  currentWeather: "/api/current-weather"
};
const REFRESH_INTERVAL_MS = 5000;
const HISTORY_REFRESH_INTERVAL_MS = 30000;
const WEATHER_REFRESH_INTERVAL_MS = 600000;
const demo = {
  latest: {
    device_id: "master-esp32-01",
    reading_id: "demo-preview-reading",
    timestamp_MYT: new Date().toISOString(),
    water_level: 6.35,
    rate_of_rise: 2.1,
    device_risk: "MODERATE",
    predicted_risk: "LOW",
    rssi: -20
  }
};
const state = {
  latest: null,
  history: [],
  forecast: [],
  forecastError: null,
  currentWeather: null,
  currentWeatherError: null,
  connected: false,
  latestLoading: false
};
const titles = {
  overview: "Overview",
  forecast: "Forecast",
  "weather-detail": "Full Forecast",
  alerts: "Risk & Alerts",
  health: "Network Health",
  history: "History"
};
const $ = (id) => document.getElementById(id);

/* Navigation and API access */
function showView(name) {
  const activeNavigationView = name === "weather-detail" ? "forecast" : name;
  document.querySelectorAll(".nav-link").forEach((button) => {
    const isActive = button.dataset.view === activeNavigationView;
    button.classList.toggle("active", isActive);
    if (isActive) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  document.querySelectorAll(".view").forEach((section) => {
    section.classList.toggle("active", section.id === "view-" + name);
  });
  $("page-title").textContent = titles[name] || titles.overview;

  if (name === "forecast") {
    renderRainChart();
    renderTemperatureChart();
  }
  if (name === "weather-detail") {
    loadCurrentWeather();
    renderWeatherDetail();
  }
  if (name === "history") renderHistoryCharts();
}

async function getJson(path, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: controller.signal
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || `${response.status} ${response.statusText}`);
    }
    return await response.json();
  } catch (error) {
    if (error.name === "AbortError") throw new Error(`${path} timed out after ${timeoutMs / 1000} seconds`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/* Data loading and normalization */
async function loadDashboard(loadPanels = true) {
  if (state.latestLoading) return;
  state.latestLoading = true;
  if (!state.connected) {
    $("data-mode").textContent = "Connecting…";
    $("data-mode").className = "data-badge";
    $("data-mode").title = "Loading the latest Firebase reading.";
  }
  if (loadPanels) {
    // Keep slower panels separate from the frequent live-reading poll.
    loadHistory();
    loadForecast();
    loadCurrentWeather();
  }
  try {
    const latest = await getJson(API.latest);
    if (!latest || typeof latest !== "object") throw new Error("Firebase returned no latest reading.");
    state.latest = latest;
    state.connected = true;

    setConnection("Firebase connected", "connected");
    $("firebase-status").textContent = "Connected";
    renderLatest();
    renderHealth();
  } catch (error) {
    state.latest = { ...demo.latest };
    state.connected = false;
    setConnection("Preview mode", "demo");
    $("firebase-status").textContent = "Not connected";
    $("data-mode").title = `${error.message}. Check the Python server terminal and /api/latest.`;
    renderLatest();
    renderHealth();
  } finally {
    state.latestLoading = false;
  }
}

async function loadHistory() {
  try {
    state.history = normalizeHistory(await getJson(API.history));
  } catch (error) {
    state.history = [];
    $("history-description").textContent = `History unavailable: ${error.message}`;
  }
  renderHistory();
  renderChart();
  renderAlerts();
}

async function loadForecast() {
  try {
    state.forecast = normalizeForecast(await getJson(API.forecast, 15000));
    state.forecastError = null;
  } catch (error) {
    state.forecast = [];
    state.forecastError = error.message;
  }
  renderForecast();
  renderWeatherDetail();
}

async function loadCurrentWeather() {
  const condition = $("weather-condition");
  if (condition) condition.textContent = "Loading current weather…";
  state.currentWeatherError = null;
  try {
    state.currentWeather = await getJson(API.currentWeather, 12000);
    renderWeatherDetail();
    renderAlerts();
  } catch (error) {
    state.currentWeather = null;
    state.currentWeatherError = error.message;
    if (condition) condition.textContent = "Current weather is temporarily unavailable.";
    renderWeatherDetail();
    renderAlerts();
  }
}

function setConnection(label, mode) {
  $("connection-label").textContent = label;
  const badge = $("data-mode");
  badge.textContent = mode === "connected" ? "● LIVE DATA" : "● DEMO PREVIEW";
  badge.className = `data-badge ${mode}`;
}

function normalizeHistory(input) {
  const rows = Array.isArray(input)
    ? input
    : Object.entries(input || {}).map(([key, row]) => ({
        ...row,
        reading_id: row.reading_id || key
      }));

  return rows
    .filter((row) => row && row.timestamp_MYT)
    .sort((a, b) => new Date(a.timestamp_MYT) - new Date(b.timestamp_MYT));
}

function normalizeForecast(input) {
  return (Array.isArray(input) ? input : []).filter((row) => row && row.date);
}

function forecastUnavailableMessage() {
  if (state.forecastError) {
    return "Weather forecast unavailable. Check the OpenWeather API key and server logs.";
  }
  return state.connected
    ? "Forecast unavailable right now."
    : "Forecast appears when the API server is configured.";
}

/* Dashboard panels */
function renderLatest() {
  const latest = state.latest || {};
  $("water-level").textContent = number(latest.water_level);
  $("rate-rise").textContent = number(latest.rate_of_rise);
  const deviceRisk = risk(latest.device_risk);
  const predictedRisk = risk(latest.predicted_risk);
  const deviceEl = $("device-risk");
  const predictedEl = $("predicted-risk");
  deviceEl.textContent = deviceRisk;
  predictedEl.textContent = predictedRisk;
  deviceEl.closest(".metric-card").className = `metric-card ${riskClass(deviceRisk)}`;
  predictedEl.closest(".metric-card").className = `metric-card ${riskClass(predictedRisk)}`;
  $("device-assessment").textContent = deviceRisk === "UNKNOWN" ? "Not included in reading" : deviceRisk;
  $("model-assessment").textContent = predictedRisk === "UNKNOWN"
    ? "Not included in reading"
    : latest.prediction_mode === "lab_simulation_5min"
      ? `${predictedRisk} · 5 min ahead`
      : latest.simulation_mode
        ? `${predictedRisk} · lab mode · water-only fallback`
        : `${predictedRisk} · demo prediction`;
  $("device-dot").style.background = riskColor(deviceRisk);
  const rate = Number(latest.rate_of_rise);
  $("rise-trend").textContent = rate > 0.02 ? "Rising" : rate < -0.02 ? "Falling" : "Stable";
  $("last-updated").textContent = latest.timestamp_MYT ? formatDate(latest.timestamp_MYT) : "No timestamp";
  renderAlerts();
}

function renderHistory() {
  const recordCount = state.history.length;
  $("history-count").textContent = `${state.history.length} readings`;
  $("history-total").textContent = `${recordCount} records`;
  $("history-description").textContent = recordCount
    ? `Showing ${recordCount} saved readings`
    : state.connected
      ? "No readings are stored yet."
      : "No live history loaded in preview mode";
  renderHistoryCharts();
}

function renderForecast() {
  const records = state.forecast.slice(0, 5);
  const preview = $("forecast-preview");
  if (preview) {
    preview.innerHTML = records.length
      ? records.map((row) => [
          '<div class="forecast-day">',
          '<div class="day-date">', escapeHtml(row.date), "</div>",
          '<div class="day-summary">', escapeHtml(row.summary_forecast || "Forecast unavailable"), "</div>",
          '<div class="day-rain">Rain ', escapeHtml(row.rainfall_mm ?? "—"), " mm</div>",
          '<div class="day-pop">Peak rain chance ', escapeHtml(weatherNumber(row.rain_probability_pct, 0)), "%</div>",
          '<div class="day-temp">', escapeHtml(row.min_temp ?? "—"),
          "° – ", escapeHtml(row.max_temp ?? "—"), "°C</div>",
          "</div>"
        ].join("")).join("")
      : `<div class="forecast-loading">${forecastUnavailableMessage()}</div>`;
  }
  renderRainChart();
  renderTemperatureChart();
}

function currentWeatherIcon(description) {
  const text = String(description || "").toLowerCase();
  if (text.includes("thunder")) return "⛈️";
  if (text.includes("rain") || text.includes("drizzle")) return "🌧️";
  if (text.includes("snow")) return "🌨️";
  if (text.includes("clear")) return "☀️";
  if (text.includes("cloud")) return "☁️";
  if (text.includes("fog") || text.includes("mist") || text.includes("haze")) return "🌫️";
  return "🌤️";
}

/* Full forecast detail */
function renderWeatherDetail() {
  const current = state.currentWeather || {};
  const location = current.location || "Taman Rimba Templer, Rawang";
  const city = $("weather-city");
  const locationLabel = $("weather-location");
  if (city) city.textContent = location;
  if (locationLabel) locationLabel.textContent = location;

  const timestamp = $("weather-now-time");
  if (timestamp) {
    timestamp.textContent = current.observed_at
      ? formatWeatherObservation(current.observed_at)
      : "Observation time unavailable";
  }
  if ($("weather-temperature")) $("weather-temperature").textContent = current.temperature ?? "—";
  if ($("weather-chart-temperature")) $("weather-chart-temperature").textContent = current.temperature ?? "—";
  if ($("current-weather-humidity")) $("current-weather-humidity").textContent = current.humidity ?? "—";
  if ($("current-weather-wind")) $("current-weather-wind").textContent = current.wind_speed_kmh ?? "—";
  if ($("current-weather-rainfall")) {
    $("current-weather-rainfall").textContent = weatherNumber(current.rainfall_last_hour_mm);
  }
  const overviewCondition = $("overview-rainfall");
  const overviewConditionNote = $("overview-rainfall-note");
  const overviewWeatherIcon = $("overview-weather-icon");
  if (overviewCondition) {
    overviewCondition.textContent = state.currentWeather
      ? current.description || "Conditions unavailable"
      : state.currentWeatherError ? "Unavailable" : "Waiting for data";
  }
  if (overviewWeatherIcon) overviewWeatherIcon.textContent = weatherSymbol(current.description);
  if (overviewConditionNote) {
    overviewConditionNote.textContent = state.currentWeather
      ? current.observed_at
        ? `OpenWeather · ${formatWeatherObservation(current.observed_at)}`
        : "OpenWeather"
      : state.currentWeatherError
        ? "Current weather unavailable"
        : "Waiting for weather data";
    overviewConditionNote.title = state.currentWeatherError || "";
  }
  if ($("weather-condition")) $("weather-condition").textContent = current.description || "Current conditions unavailable";
  if ($("weather-icon")) $("weather-icon").textContent = weatherSymbol(current.description);

  const dayList = $("weather-day-list");
  if (dayList) {
    dayList.innerHTML = state.forecast.length
      ? state.forecast.map((row, index) => [
          '<article class="weather-day', index === 0 ? " is-today" : "", '">',
          "<strong>", escapeHtml(formatForecastDate(row.date, index)), "</strong>",
          '<span class="weather-day-icon" aria-hidden="true">', weatherSymbol(row.summary_forecast), "</span>",
          '<span class="weather-day-summary">', escapeHtml(row.summary_forecast || "Forecast unavailable"), "</span>",
          '<span class="weather-day-rain">Rain ', escapeHtml(row.rainfall_mm ?? "—"), " mm</span>",
          '<span class="weather-day-pop">Peak rain chance ', escapeHtml(weatherNumber(row.rain_probability_pct, 0)), "%</span>",
          '<span class="weather-day-humidity">Humidity ', escapeHtml(row.humidity ?? "—"), "%</span>",
          '<span class="weather-day-temperatures">', escapeHtml(row.min_temp ?? "—"),
          "° / ", escapeHtml(row.max_temp ?? "—"), "°C</span>",
          "</article>"
        ].join("")).join("")
      : `<div class="forecast-loading">${forecastUnavailableMessage()}</div>`;
  }
  renderDetailedTemperatureChart();
}

function formatForecastDate(value, index) {
  const date = new Date(`${value}T00:00:00`);
  if (!Number.isNaN(date.getTime())) {
    return new Intl.DateTimeFormat("en-MY", {
      weekday: "short",
      month: "short",
      day: "numeric"
    }).format(date);
  }
  return index === 0 ? "Today" : String(value || `Day ${index + 1}`);
}

function formatWeatherObservation(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Observation time unavailable";
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: "Asia/Kuala_Lumpur",
    hour: "numeric",
    minute: "2-digit",
    weekday: "short",
    month: "short",
    day: "numeric"
  }).format(date);
}

function weatherSymbol(description) {
  const text = String(description || "").toLowerCase();
  if (text.includes("rain") || text.includes("drizzle")) return "☂";
  if (text.includes("clear") || text.includes("sun")) return "☀";
  if (text.includes("thunder")) return "⚡";
  if (text.includes("cloud")) return "☁";
  return "◌";
}

function renderDetailedTemperatureChart() {
  const canvas = $("detailed-temp-chart");
  const empty = $("detailed-temp-empty");
  if (!canvas || !empty) return;
  const records = state.forecast.filter((row) => (
    row.max_temp != null &&
    row.max_temp !== "" &&
    Number.isFinite(Number(row.max_temp))
  ));
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, rect.width * ratio);
  canvas.height = Math.max(1, rect.height * ratio);

  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const w = rect.width;
  const h = rect.height;
  const pad = { l: 8, r: 8, t: 12, b: 22 };
  ctx.clearRect(0, 0, w, h);
  if (!records.length || w < 2) {
    empty.style.display = "grid";
    return;
  }
  empty.style.display = "none";

  const values = records.map((row) => Number(row.max_temp));
  const low = Math.min(...values) - 1;
  const high = Math.max(...values) + 1;
  const spread = Math.max(high - low, 1);
  const xAt = (index) => pad.l + (w - pad.l - pad.r) * (
    records.length === 1 ? 0.5 : index / (records.length - 1)
  );
  const points = values.map((value, index) => ({
    x: xAt(index),
    y: pad.t + (h - pad.t - pad.b) * (high - value) / spread
  }));

  ctx.beginPath();
  ctx.moveTo(points[0].x, h - pad.b);
  points.forEach((point) => ctx.lineTo(point.x, point.y));
  ctx.lineTo(points[points.length - 1].x, h - pad.b);
  ctx.closePath();
  ctx.fillStyle = "rgba(79, 145, 245, 0.10)";
  ctx.fill();

  ctx.beginPath();
  points.forEach((point, index) => {
    if (index) ctx.lineTo(point.x, point.y);
    else ctx.moveTo(point.x, point.y);
  });
  ctx.strokeStyle = "#4F91F5";
  ctx.lineWidth = 2;
  ctx.stroke();

  points.forEach((point, index) => {
    ctx.beginPath();
    ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = "#4F91F5";
    ctx.fill();
    ctx.fillStyle = "#5F6368";
    ctx.font = "10px DM Sans, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(formatForecastDate(records[index].date, index).split(",")[0], point.x, h - 7);
  });
}

function renderTemperatureChart() {
  const canvas = $("temperature-chart"), empty = $("temperature-chart-empty");
  if (!canvas || !empty) return;

  const records = state.forecast.slice(0, 7).map((row) => ({
    date: row.date,
    min: row.min_temp == null || row.min_temp === "" ? NaN : Number(row.min_temp),
    max: row.max_temp == null || row.max_temp === "" ? NaN : Number(row.max_temp)
  })).filter((row) => Number.isFinite(row.min) && Number.isFinite(row.max));

  const rect = canvas.getBoundingClientRect(), ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, rect.width * ratio);
  canvas.height = Math.max(1, rect.height * ratio);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const w = rect.width, h = rect.height, pad = { l: 34, r: 10, t: 14, b: 30 };
  ctx.clearRect(0, 0, w, h);

  if (!records.length || w < 2) {
    empty.style.display = "grid";
    return;
  }
  empty.style.display = "none";

  const temperatures = records.flatMap((row) => [row.min, row.max]);
  const low = Math.floor(Math.min(...temperatures) - 1);
  const high = Math.ceil(Math.max(...temperatures) + 1);
  const spread = Math.max(high - low, 1);
  const plotHeight = h - pad.t - pad.b;
  const xAt = (index) => pad.l + (w - pad.l - pad.r) * (records.length === 1 ? 0.5 : index / (records.length - 1));
  const yAt = (value) => pad.t + plotHeight * (high - value) / spread;
  const minPoints = records.map((row, index) => ({ x: xAt(index), y: yAt(row.min) }));
  const maxPoints = records.map((row, index) => ({ x: xAt(index), y: yAt(row.max) }));

  ctx.font = "10px DM Sans, sans-serif";
  ctx.textBaseline = "middle";
  ctx.textAlign = "right";
  for (let i = 0; i < 4; i++) {
    const value = high - spread * i / 3;
    const y = pad.t + plotHeight * i / 3;
    ctx.strokeStyle = "#D6E9E9";
    ctx.setLineDash([3, 5]);
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#5F777B";
    ctx.fillText(`${value.toFixed(0)}°`, pad.l - 6, y);
  }

  ctx.beginPath();
  minPoints.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
  maxPoints.slice().reverse().forEach((point) => ctx.lineTo(point.x, point.y));
  ctx.closePath();
  ctx.fillStyle = "rgba(17, 181, 196, 0.12)";
  ctx.fill();

  for (const [points, color] of [[minPoints, "#007C83"], [maxPoints, "#11B5C4"]]) {
    ctx.beginPath();
    points.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    points.forEach((point) => {
      ctx.beginPath(); ctx.arc(point.x, point.y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
    });
  }

  ctx.fillStyle = "#5F777B";
  ctx.textAlign = "center";
  records.forEach((row, index) => {
    const date = new Date(`${row.date}T00:00:00`);
    const label = Number.isNaN(date.getTime())
      ? String(row.date).slice(0, 6)
      : new Intl.DateTimeFormat("en-MY", {
          day: "numeric",
          month: "short"
        }).format(date);
    ctx.fillText(label, xAt(index), h - 11);
  });
}

function renderRainChart() {
  const canvas = $("rain-chart");
  const empty = $("rain-chart-empty");
  if (!canvas || !empty) return;

  const records = state.forecast
    .slice(0, 5)
    .filter((row) => row.rainfall_mm != null && Number.isFinite(Number(row.rainfall_mm)));
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, rect.width * ratio);
  canvas.height = Math.max(1, rect.height * ratio);

  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const w = rect.width;
  const h = rect.height;
  const pad = { l: 34, r: 10, t: 18, b: 30 };
  const plotHeight = h - pad.t - pad.b;
  ctx.clearRect(0, 0, w, h);

  if (!records.length || w < 2) {
    if (state.forecast.length && !state.forecastError) {
      empty.textContent = "Rainfall data is missing from the server response. Restart or redeploy the updated server.";
    } else if (state.forecastError) {
      empty.textContent = forecastUnavailableMessage();
    }
    empty.style.display = "grid";
    return;
  }
  empty.style.display = "none";

  const values = records.map((row) => Math.max(0, Number(row.rainfall_mm)));
  const max = Math.max(...values, 1);
  const xAt = (index) => pad.l + (w - pad.l - pad.r) * (index + 0.5) / records.length;
  const yAt = (value) => pad.t + plotHeight * (1 - value / max);

  ctx.font = "10px DM Sans, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let tick = 0; tick <= 3; tick++) {
    const value = max * (1 - tick / 3);
    const y = pad.t + plotHeight * tick / 3;
    ctx.beginPath();
    ctx.setLineDash([3, 5]);
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.strokeStyle = "#D6E9E9";
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#5F777B";
    ctx.fillText(value.toFixed(value < 1 ? 1 : 0), pad.l - 6, y);
  }

  const slotWidth = (w - pad.l - pad.r) / records.length;
  const barWidth = Math.min(34, slotWidth * 0.54);
  records.forEach((row, index) => {
    const value = values[index];
    const x = xAt(index);
    const y = yAt(value);
    const barHeight = Math.max(2, h - pad.b - y);
    ctx.fillStyle = "#4F91F5";
    ctx.fillRect(x - barWidth / 2, h - pad.b - barHeight, barWidth, barHeight);

    ctx.fillStyle = "#52616B";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(`${value.toFixed(1)} mm`, x, Math.max(pad.t + 10, y - 4));
    ctx.textBaseline = "top";
    ctx.fillText(formatForecastDate(row.date, index).split(",")[0], x, h - pad.b + 7);
  });
}

function renderAlerts() {
  const latest = state.latest || {};
  const deviceRisk = risk(latest.device_risk);
  const modelRisk = risk(latest.predicted_risk);
  const risks = [deviceRisk, modelRisk];
  const severity = risks.includes("HIGH")
    ? "high"
    : risks.includes("MODERATE")
      ? "moderate"
      : risks.includes("LOW")
        ? "low"
        : "unknown";
  const elevated = severity === "high" || severity === "moderate";
  const latestTime = latest.timestamp_MYT ? formatDate(latest.timestamp_MYT) : "No recent reading";
  const levelText = latest.water_level == null
    ? "Water level not reported"
    : `${number(latest.water_level)} cm`;
  const rate = latest.rate_of_rise == null || latest.rate_of_rise === "" ? NaN : Number(latest.rate_of_rise);
  const rateText = Number.isFinite(rate)
    ? `${rate >= 0 ? "+" : ""}${rate.toFixed(2)} cm/min`
    : "Rate not reported";
  const rateWarning = Number.isFinite(rate) && rate > 0.02;
  const rateStatus = !Number.isFinite(rate)
    ? "Rate data unavailable"
    : rateWarning
      ? "Upward trend detected"
      : rate < -0.02
        ? "Water level is falling"
        : "No upward trend detected";
  const riskCard = $("alert-risk-card");
  ["high", "moderate", "low", "unknown"].forEach((tone) => {
    riskCard.classList.remove(`alert-tone-${tone}`);
  });
  riskCard.classList.add(`alert-tone-${severity}`);
  $("alert-risk-title").textContent = elevated
    ? "Elevated Risk Triggered"
    : severity === "unknown"
      ? "Risk Status Unavailable"
      : "No Elevated Risk";
  $("alert-risk-note").textContent = `Device: ${deviceRisk} · ML: ${modelRisk}`;
  $("alert-risk-time").textContent = latestTime;
  $("alert-risk-level").textContent = levelText;

  const rateCard = $("alert-rate-card");
  rateCard.classList.remove("alert-tone-high", "alert-tone-moderate", "alert-tone-low", "alert-tone-neutral");
  const rateTone = !Number.isFinite(rate)
    ? "alert-tone-neutral"
    : rateWarning
      ? "alert-tone-high"
      : rate < -0.02
        ? "alert-tone-moderate"
        : "alert-tone-low";
  rateCard.classList.add(rateTone);
  $("alert-rate-note").textContent = rateStatus;
  $("alert-rate-time").textContent = latestTime;
  $("alert-rate-value").textContent = rateText;

  const weatherCard = $("alert-weather-card");
  if (weatherCard) {
    const current = state.currentWeather;
    const description = String(current?.description || "").trim();
    const hasWeather = Boolean(description);
    weatherCard.classList.remove("alert-tone-neutral", "alert-tone-unavailable");
    weatherCard.classList.add(hasWeather ? "alert-tone-neutral" : "alert-tone-unavailable");
    $("alert-weather-value").textContent = hasWeather
      ? description.charAt(0).toUpperCase() + description.slice(1)
      : "Unavailable";
    $("alert-weather-icon").textContent = hasWeather ? currentWeatherIcon(description) : "◌";
    $("alert-weather-note").textContent = current?.observed_at
      ? "OpenWeather · " + formatWeatherObservation(current.observed_at)
      : "OpenWeather · current conditions";
    $("alert-weather-status").textContent = !hasWeather
      ? state.currentWeatherError
        ? "Current weather data unavailable"
        : "Waiting for weather data"
      : current.location || "Regional weather estimate";
  }

  renderPacketMetrics(latest);
}

function renderPacketMetrics(latest) {
  const received = Number(latest.packets_received);
  const lost = Number(latest.packets_lost);
  const expected = Number(latest.packets_expected);
  const hasCounters = [latest.packets_received, latest.packets_lost, latest.packets_expected]
    .every((value) => value != null && value !== "" && Number.isFinite(Number(value)))
    && received >= 0
    && lost >= 0
    && expected >= received
    && expected === received + lost;

  const cards = [
    {
      card: $("packet-loss-card"),
      note: $("packet-loss-note"),
      value: $("packet-loss-value"),
      status: $("packet-loss-status")
    },
    {
      card: $("packet-reliability-card"),
      note: $("packet-reliability-note"),
      value: $("packet-reliability-value"),
      status: $("packet-reliability-status")
    }
  ];

  cards.forEach((parts) => {
    if (!parts.card || !parts.note || !parts.value || !parts.status) return;
    parts.card.classList.remove("alert-tone-neutral", "alert-tone-unavailable", "alert-tone-high", "alert-tone-low");
    const tone = !hasCounters
      ? "alert-tone-unavailable"
      : parts.card.id === "packet-loss-card" && expected > 0
        ? (lost * 100 / expected > 5 ? "alert-tone-high" : "alert-tone-low")
        : "alert-tone-neutral";
    parts.card.classList.add(tone);
    parts.note.textContent = hasCounters
      ? `Cumulative since gateway boot · ${received} received`
      : "LoRa packet counters";
    parts.value.textContent = hasCounters
      ? `${(expected ? lost * 100 / expected : 0).toFixed(2)}% loss`
      : "Waiting for data";
    parts.status.textContent = !hasCounters
      ? "Packet counters are not included in the latest reading."
      : expected === 0
        ? "No packets received yet"
        : lost === 0
          ? `No packets lost across ${received} received`
          : `${lost} packet${lost === 1 ? "" : "s"} missed of ${expected} expected`;
  });
}

function renderHealth() {
  const latest = state.latest || {};
  const date = latest.timestamp_MYT ? new Date(latest.timestamp_MYT) : null;
  const ageSeconds = date ? (Date.now() - date.getTime()) / 1000 : Infinity;
  const online = state.connected && ageSeconds < 120;
  const hasMeasurement = latest.water_level != null;
  $("master-status").textContent = online
    ? "Active · reading recent"
    : state.connected
      ? "No recent readings"
      : "Preview only";
  $("sensor-status").textContent = hasMeasurement ? "Reporting measurements" : "Waiting for data";
  $("firebase-status").textContent = state.connected ? "Connected" : "Not connected";
  $("master-seen").textContent = date ? `Last packet ${formatRelative(ageSeconds)} ago` : "No recent reading";
  $("sensor-seen").textContent = latest.reading_id ? `Reading ${latest.reading_id}` : "Reading ID not available";
  const referenceDistance = latest.reference_distance_cm == null || latest.reference_distance_cm === ""
    ? NaN
    : Number(latest.reference_distance_cm);
  const hasReferenceDistance = Number.isFinite(referenceDistance) && referenceDistance > 0;
  $("sensor-reference-distance").textContent = hasReferenceDistance
    ? `${referenceDistance.toFixed(2)} cm`
    : "Waiting for data";
  $("sensor-calibration-status").textContent = hasReferenceDistance
    ? "Live reference distance from the upstream node"
    : "Reference distance is not included in the latest reading.";
  const packetNumber = latest.packet_number == null || latest.packet_number === ""
    ? NaN
    : Number(latest.packet_number);
  const hasPacketNumber = Number.isFinite(packetNumber) && packetNumber >= 0;
  $("telemetry-packet-note").textContent = hasPacketNumber
    ? "Latest sequence received by master gateway"
    : "Latest upstream packet";
  $("telemetry-packet-number").textContent = hasPacketNumber
    ? `Packet #${Math.trunc(packetNumber)}`
    : "Waiting for data";
  $("telemetry-packet-status").textContent = hasPacketNumber
    ? "Packet number from the latest master reading; slave receipt is not confirmed."
    : "Packet number is not included in the latest reading.";
  setHealthCardTone("master-card", online ? "low" : "unavailable");
  const sensorTone = !hasMeasurement ? "unavailable" : online ? "low" : "moderate";
  setHealthCardTone("sensor-card", sensorTone);
  setHealthCardTone("calibration-card", hasReferenceDistance ? "neutral" : "unavailable");
  setHealthCardTone("telemetry-card", hasPacketNumber ? "neutral" : "unavailable");
  setHealthCardTone("gateway-card", state.connected ? "low" : "unavailable");
  $("rssi-value").textContent = latest.rssi == null ? "Not reported" : `${latest.rssi} dBm`;
}

function setHealthCardTone(cardId, tone) {
  const card = $(cardId);
  ["high", "moderate", "low", "unavailable", "neutral"].forEach((name) => {
    card.classList.remove(`alert-tone-${name}`);
  });
  card.classList.add(`alert-tone-${tone}`);
}

function renderChart() {
  const canvas = $("level-chart");
  const empty = $("chart-empty");
  if (!canvas || !empty) return;

  const values = state.history
    .slice(-60)
    .filter((row) => Number.isFinite(Number(row.water_level)));
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, rect.width * ratio);
  canvas.height = Math.max(1, rect.height * ratio);

  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const w = rect.width;
  const h = rect.height;
  const pad = { l: 35, r: 8, t: 12, b: 23 };
  ctx.clearRect(0, 0, w, h);
  if (values.length < 2) {
    empty.style.display = "block";
    return;
  }
  empty.style.display = "none";

  const numbers = values.map((row) => Number(row.water_level));
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  const spread = Math.max(max - min, 1);
  const plotHeight = h - pad.t - pad.b;
  ctx.font = "10px DM Sans, sans-serif";
  ctx.textBaseline = "middle";
  for (let i = 0; i < 4; i++) {
    const y = pad.t + plotHeight * i / 3;
    const label = (max - spread * i / 3).toFixed(1);
    ctx.strokeStyle = "#D6E9E9";
    ctx.setLineDash([3, 5]);
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#5F777B";
    ctx.textAlign = "right";
    ctx.fillText(label, pad.l - 7, y);
  }

  const points = numbers.map((value, index) => ({
    x: pad.l + (w - pad.l - pad.r) * index / (numbers.length - 1),
    y: pad.t + plotHeight * (max - value) / spread
  }));
  const fill = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
  fill.addColorStop(0, "rgba(17, 181, 196, 0.14)");
  fill.addColorStop(1, "rgba(17, 181, 196, 0)");

  ctx.beginPath();
  points.forEach((point, index) => {
    if (index) ctx.lineTo(point.x, point.y);
    else ctx.moveTo(point.x, point.y);
  });
  ctx.lineTo(points[points.length - 1].x, h - pad.b);
  ctx.lineTo(points[0].x, h - pad.b);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();

  ctx.beginPath();
  points.forEach((point, index) => {
    if (index) ctx.lineTo(point.x, point.y);
    else ctx.moveTo(point.x, point.y);
  });
  ctx.strokeStyle = "#11B5C4";
  ctx.lineWidth = 2;
  ctx.stroke();

  const lastPoint = points[points.length - 1];
  ctx.beginPath();
  ctx.arc(lastPoint.x, lastPoint.y, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = "#007C83";
  ctx.fill();
}

function renderHistoryCharts() {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const recent = state.history.filter((row) => {
    const timestamp = new Date(row.timestamp_MYT).getTime();
    return Number.isFinite(timestamp) && timestamp >= cutoff;
  });
  drawHistoryChart("history-level-chart", "history-level-empty", recent, "water_level");
  drawHistoryChart("history-rate-chart", "history-rate-empty", recent, "rate_of_rise");
}

function drawHistoryChart(canvasId, emptyId, rows, field) {
  const canvas = $(canvasId), empty = $(emptyId);
  const rect = canvas.getBoundingClientRect(), ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(rect.width * ratio));
  canvas.height = Math.max(1, Math.round(rect.height * ratio));
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const w = rect.width, h = rect.height, pad = { l: 10, r: 4, t: 8, b: 8 };
  ctx.clearRect(0, 0, w, h);
  const values = rows
    .filter((row) => row[field] != null && row[field] !== "")
    .map((row) => Number(row[field]))
    .filter(Number.isFinite);
  if (values.length < 2 || w < 2 || h < 2) {
    empty.style.display = "block";
    return;
  }
  empty.style.display = "none";

  const min = Math.min(...values), max = Math.max(...values);
  const spread = Math.max(max - min, Math.abs(max) * 0.08, 1);
  for (let i = 0; i < 4; i++) {
    const y = pad.t + (h - pad.t - pad.b) * i / 3;
    ctx.beginPath();
    ctx.setLineDash([2, 4]);
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.strokeStyle = "#E7EAEC";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const points = values.map((value, index) => ({
    x: pad.l + (w - pad.l - pad.r) * index / (values.length - 1),
    y: pad.t + (h - pad.t - pad.b) * (max - value + spread * 0.08) / (spread * 1.16)
  }));
  const drawLine = () => {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      const midX = (points[i - 1].x + points[i].x) / 2;
      ctx.quadraticCurveTo(points[i - 1].x, points[i - 1].y, midX, (points[i - 1].y + points[i].y) / 2);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x, last.y);
  };
  const fill = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
  fill.addColorStop(0, "rgba(17, 181, 196, 0.18)");
  fill.addColorStop(1, "rgba(17, 181, 196, 0)");
  drawLine();
  ctx.lineTo(points[points.length - 1].x, h - pad.b);
  ctx.lineTo(points[0].x, h - pad.b);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  drawLine();
  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 1.6;
  ctx.stroke();
}

function exportHistory() {
  const columns = ["timestamp_MYT", "device_id", "reading_id", "water_level", "rate_of_rise", "device_risk", "predicted_risk"];
  const rows = state.history.map((row) => columns.map((key) => {
    const value = String(row[key] ?? "").replaceAll('"', '""');
    return `"${value}"`;
  }).join(","));
  const csv = [columns.join(","), ...rows].join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "aquapredict-reading-history.csv";
  link.click();
  URL.revokeObjectURL(url);
}

/* Shared formatting and risk helpers */
function risk(value) {
  const normalized = String(value || "UNKNOWN").toUpperCase();
  return ["LOW", "MODERATE", "HIGH"].includes(normalized) ? normalized : "UNKNOWN";
}

function riskClass(value) {
  return value === "HIGH" ? "risk-high" : value === "MODERATE" ? "risk-moderate" : value === "LOW" ? "risk-low" : "";
}

function riskColor(value) {
  return value === "HIGH" ? "#EF4444" : value === "MODERATE" ? "#F59E0B" : value === "LOW" ? "#10B981" : "#64748B";
}

function number(value) {
  const parsed = Number(value);
  return value == null || !Number.isFinite(parsed) ? "—" : parsed.toFixed(2);
}

function weatherNumber(value, digits = 1) {
  if (value == null || value === "") return "—";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toFixed(digits) : "—";
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: "Asia/Kuala_Lumpur",
    dateStyle: "medium",
    timeStyle: "medium"
  }).format(date);
}

function formatRelative(seconds) {
  if (!Number.isFinite(seconds)) return "unknown time";
  if (seconds < 60) return `${Math.max(0, Math.floor(seconds))} sec`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  return `${Math.floor(seconds / 3600)} hr`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

/* Startup */
document.querySelectorAll(".nav-link").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.view));
});
document.querySelectorAll("[data-open-view]").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.openView));
});
let logoClickCount = 0;
let logoClickResetTimer = null;
document.querySelector(".brand")?.addEventListener("click", (event) => {
  event.preventDefault();
  showView("overview");
  logoClickCount += 1;
  window.clearTimeout(logoClickResetTimer);
  if (logoClickCount >= 5) {
    logoClickCount = 0;
    const calibrationWindow = window.open("/calibration.html", "_blank");
    if (calibrationWindow) {
      calibrationWindow.opener = null;
    } else {
      window.location.assign("/calibration.html");
    }
    return;
  }
  logoClickResetTimer = window.setTimeout(() => {
    logoClickCount = 0;
  }, 4000);
});
$("refresh-button")?.addEventListener("click", () => loadDashboard(true));
$("export-history")?.addEventListener("click", exportHistory);
window.addEventListener("resize", () => {
  renderChart();
  renderHistoryCharts();
  renderTemperatureChart();
  renderDetailedTemperatureChart();
  renderRainChart();
});

loadDashboard();
setInterval(() => loadDashboard(false), REFRESH_INTERVAL_MS);
setInterval(loadHistory, HISTORY_REFRESH_INTERVAL_MS);
setInterval(loadForecast, WEATHER_REFRESH_INTERVAL_MS);
setInterval(loadCurrentWeather, WEATHER_REFRESH_INTERVAL_MS);
