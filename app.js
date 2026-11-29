const demo = {
  latest: {
    device_id: "master-esp32-01", reading_id: "demo-preview-reading", timestamp_MYT: new Date().toISOString(),
    water_level: 6.35, rate_of_rise: 0.0, device_risk: "LOW", predicted_risk: "Moderate", rssi: null
  },
  history: [], forecast: []
};
let state = { latest: null, history: [], forecast: [], connected: false };
const titles = { overview: "Overview", forecast: "Forecast", alerts: "Risk & Alerts", health: "Network Health", history: "History" };
const $ = (id) => document.getElementById(id);

document.querySelectorAll(".nav-link").forEach((button) => button.addEventListener("click", () => showView(button.dataset.view)));
document.querySelectorAll("[data-open-view]").forEach((button) => button.addEventListener("click", () => showView(button.dataset.openView)));
$("refresh-button").addEventListener("click", loadDashboard);
$("forecast-refresh").addEventListener("click", loadForecast);
$("export-history").addEventListener("click", exportHistory);
window.addEventListener("resize", () => drawChart(state.history));

function showView(name) {
  document.querySelectorAll(".nav-link").forEach((button) => button.classList.toggle("active", button.dataset.view === name));
  document.querySelectorAll(".view").forEach((section) => section.classList.toggle("active", section.id === `view-${name}`));
  $("page-title").textContent = titles[name] || "Overview";
}

async function getJson(path, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal });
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

async function loadDashboard() {
  $("data-mode").textContent = "Connecting…";
  $("data-mode").className = "data-badge";
  $("data-mode").title = "Loading the latest Firebase reading.";
  // Load optional panels independently so they cannot block the live status.
  loadHistory();
  loadForecast();
  try {
    const latest = await getJson("/api/latest");
    if (!latest || typeof latest !== "object") throw new Error("Firebase returned no latest reading.");
    state.latest = latest;
    state.connected = true;

    setConnection("Firebase connected", "connected");
    $("firebase-status").textContent = "Connected";
        renderLatest();
    renderHealth();
  } catch (error) {
    state.latest = demo.latest;
    state.connected = false;
    setConnection("Preview mode", "demo");
    $("firebase-status").textContent = "Not connected";
    $("data-mode").title = `${error.message}. Check the Python server terminal and /api/latest.`;
    renderLatest();
    renderHealth();
  }
}

async function loadHistory() {
  try {
    state.history = normalizeHistory(await getJson("/api/history"));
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
    state.forecast = normalizeForecast(await getJson("/api/forecast", 15000));
  } catch (error) {
    state.forecast = [];
    $("forecast-preview").dataset.error = error.message;
  }
  renderForecast();
}

function setConnection(label, mode) {
  $("connection-label").textContent = label;
  const badge = $("data-mode");
  badge.textContent = mode === "connected" ? "● LIVE DATA" : "● DEMO PREVIEW";
  badge.className = `data-badge ${mode}`;
}

function normalizeHistory(input) {
  const rows = Array.isArray(input) ? input : Object.entries(input || {}).map(([key, row]) => ({ ...row, reading_id: row.reading_id || key }));
  return rows.filter((row) => row && row.timestamp_MYT).sort((a, b) => new Date(a.timestamp_MYT) - new Date(b.timestamp_MYT));
}

function normalizeForecast(input) {
  return (Array.isArray(input) ? input : []).filter((row) => row && row.date);
}

function renderAll() {
  renderLatest(); renderHistory(); renderChart(); renderForecast(); renderAlerts(); renderHealth();
}

function renderLatest() {
  const latest = state.latest || {};
  $("water-level").textContent = number(latest.water_level);
  $("rate-rise").textContent = number(latest.rate_of_rise);
  const deviceRisk = risk(latest.device_risk);
  const predictedRisk = risk(latest.predicted_risk);
  const deviceEl = $("device-risk"), predictedEl = $("predicted-risk");
  deviceEl.textContent = deviceRisk; predictedEl.textContent = predictedRisk;
  deviceEl.closest(".metric-card").className = `metric-card ${riskClass(deviceRisk)}`;
  predictedEl.closest(".metric-card").className = `metric-card ${riskClass(predictedRisk)}`;
  $("device-assessment").textContent = deviceRisk === "UNKNOWN" ? "Not included in reading" : deviceRisk;
  $("model-assessment").textContent = predictedRisk === "UNKNOWN" ? "Not included in reading" : `${predictedRisk} · demo prediction`;
  $("device-dot").style.background = riskColor(deviceRisk);
  $("rise-trend").textContent = Number(latest.rate_of_rise) > 0.02 ? "Rising" : Number(latest.rate_of_rise) < -0.02 ? "Falling" : "Stable";
  $("last-updated").textContent = latest.timestamp_MYT ? formatDate(latest.timestamp_MYT) : "No timestamp";
}

function renderHistory() {
  const rows = state.history.slice().reverse();
  $("history-count").textContent = `${state.history.length} readings`;
  $("history-total").textContent = `${rows.length} RECORDS`;
   $("history-description").textContent = rows.length ? `Showing ${rows.length} recent Firebase readings` : state.connected ? "No readings are stored yet." : "No live history loaded in preview mode";
  $("history-table").innerHTML = rows.length ? rows.map((row) => `<tr><td>${escapeHtml(formatDate(row.timestamp_MYT))}</td><td>${number(row.water_level)} cm</td><td>${number(row.rate_of_rise)} cm/min</td><td>${riskPill(row.device_risk)}</td><td>${riskPill(row.predicted_risk)}</td></tr>`).join("") : '<tr><td colspan="5" class="empty-cell">No Firebase reading history loaded.</td></tr>';
}

function renderForecast() {
  const records = state.forecast.slice(0, 5);
  $("forecast-preview").innerHTML = records.length ? records.map((row) => `<div class="forecast-day"><div class="day-date">${escapeHtml(row.date)}</div><div class="day-summary">${escapeHtml(row.summary_forecast || "Forecast unavailable")}</div><div class="day-temp">${escapeHtml(row.min_temp ?? "—")}° – ${escapeHtml(row.max_temp ?? "—")}°C</div></div>`).join("") : `<div class="forecast-loading">${state.connected ? "Forecast unavailable right now." : "Forecast appears when the API server is configured."}</div>`;
  $("forecast-table").innerHTML = records.length ? records.map((row) => `<tr><td>${escapeHtml(row.date || "—")}</td><td>${escapeHtml(row.summary_forecast || "—")}</td><td>${escapeHtml(row.summary_when || "—")}</td><td>${escapeHtml(row.min_temp ?? "—")}°C</td><td>${escapeHtml(row.max_temp ?? "—")}°C</td></tr>`).join("") : '<tr><td colspan="5" class="empty-cell">No forecast records available.</td></tr>';
}

function renderAlerts() {
  const counts = { HIGH: 0, MODERATE: 0, LOW: 0 };
  const events = state.history.filter((row) => {
    const a = risk(row.device_risk), b = risk(row.predicted_risk);
    if (a === "HIGH" || b === "HIGH") { counts.HIGH++; return true; }
    if (a === "MODERATE" || b === "MODERATE") { counts.MODERATE++; return true; }
    counts.LOW++; return false;
  }).reverse().slice(0, 30);
  $("alert-summary").innerHTML = `<div class="alert-counter"><span>HIGH events in loaded history</span><strong class="risk-high-text">${counts.HIGH}</strong></div><div class="alert-counter"><span>MODERATE events in loaded history</span><strong class="risk-moderate-text">${counts.MODERATE}</strong></div><div class="alert-counter"><span>Current device / ML status</span><strong>${risk(state.latest?.device_risk)} / ${risk(state.latest?.predicted_risk)}</strong></div>`;
  $("alert-list").innerHTML = events.length ? events.map((row) => {
    const device = risk(row.device_risk), model = risk(row.predicted_risk);
    const high = device === "HIGH" || model === "HIGH";
    return `<div class="event-item"><div class="event-symbol ${high ? "high" : ""}">!</div><div><strong>${high ? "High-risk result" : "Moderate-risk result"} · ${escapeHtml(row.device_id || "sensor")}</strong><small>Device: ${device} · ML demo: ${model} · Water level: ${number(row.water_level)} cm</small></div><div class="event-time">${escapeHtml(formatDate(row.timestamp_MYT))}</div></div>`;
  }).join("") : '<div class="empty-state">No elevated risk results in the loaded readings.</div>';
}

function renderHealth() {
  const latest = state.latest || {};
  const date = latest.timestamp_MYT ? new Date(latest.timestamp_MYT) : null;
  const ageSeconds = date ? (Date.now() - date.getTime()) / 1000 : Infinity;
  const online = state.connected && ageSeconds < 120;
  $("master-status").textContent = online ? "Active · reading recent" : state.connected ? "No recent readings" : "Preview only";
  $("master-status").classList.toggle("stale", !online);
  $("sensor-status").textContent = latest.water_level != null ? "Reporting measurements" : "Waiting for data";
  $("sensor-status").classList.toggle("stale", latest.water_level == null);
  $("master-seen").textContent = date ? `Last packet ${formatRelative(ageSeconds)} ago` : "No recent reading";
  $("sensor-seen").textContent = latest.reading_id ? `Reading ${latest.reading_id}` : "Reading ID not available";
  $("rssi-value").textContent = latest.rssi == null ? "Not reported" : `${latest.rssi} dBm`;
}

function renderChart() {
  const canvas = $("level-chart"), empty = $("chart-empty"), values = state.history.slice(-60).filter((row) => Number.isFinite(Number(row.water_level)));
  const rect = canvas.getBoundingClientRect(), ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, rect.width * ratio); canvas.height = Math.max(1, rect.height * ratio);
  const ctx = canvas.getContext("2d"); ctx.scale(ratio, ratio);
  const w = rect.width, h = rect.height, pad = { l: 35, r: 8, t: 12, b: 23 };
  ctx.clearRect(0, 0, w, h);
  if (values.length < 2) { empty.style.display = "block"; return; }
  empty.style.display = "none";
  const nums = values.map((r) => Number(r.water_level)), min = Math.min(...nums), max = Math.max(...nums), spread = Math.max(max - min, 1);
  ctx.font = "10px DM Sans, sans-serif"; ctx.textBaseline = "middle";
  for (let i = 0; i < 4; i++) {
    const y = pad.t + (h - pad.t - pad.b) * i / 3;
    ctx.strokeStyle = "#25344a"; ctx.setLineDash([3, 5]); ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = "#8091a8"; ctx.textAlign = "right"; ctx.fillText((max - spread * i / 3).toFixed(1), pad.l - 7, y);
  }
  const points = nums.map((v, i) => ({ x: pad.l + (w - pad.l - pad.r) * i / (nums.length - 1), y: pad.t + (h - pad.t - pad.b) * (max - v) / spread }));
  const fill = ctx.createLinearGradient(0, pad.t, 0, h - pad.b); fill.addColorStop(0, "#5a9bff45"); fill.addColorStop(1, "#5a9bff00");
  ctx.beginPath(); points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.lineTo(points.at(-1).x, h - pad.b); ctx.lineTo(points[0].x, h - pad.b); ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
  ctx.beginPath(); points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.strokeStyle = "#70adff"; ctx.lineWidth = 2; ctx.stroke();
  points.slice(-1).forEach((p) => { ctx.beginPath(); ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2); ctx.fillStyle = "#b9d8ff"; ctx.fill(); });
}

function exportHistory() {
  const columns = ["timestamp_MYT", "device_id", "reading_id", "water_level", "rate_of_rise", "device_risk", "predicted_risk"];
  const csv = [columns.join(","), ...state.history.map((row) => columns.map((key) => `"${String(row[key] ?? "").replaceAll('"', '""')}"`).join(","))].join("\r\n");
  const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })); link.download = "aquapredict-reading-history.csv"; link.click(); URL.revokeObjectURL(link.href);
}

function risk(value) { const val = String(value || "UNKNOWN").toUpperCase(); return ["LOW", "MODERATE", "HIGH"].includes(val) ? val : "UNKNOWN"; }
function riskClass(value) { return value === "HIGH" ? "risk-high" : value === "MODERATE" ? "risk-moderate" : value === "LOW" ? "risk-low" : ""; }
function riskColor(value) { return value === "HIGH" ? "#ff697c" : value === "MODERATE" ? "#ffc45e" : value === "LOW" ? "#43d69a" : "#8799b0"; }
function riskPill(value) { const val = risk(value); return `<span class="table-risk ${val.toLowerCase()}">${val}</span>`; }
function number(value) { const n = Number(value); return value == null || !Number.isFinite(n) ? "—" : n.toFixed(2); }
function formatDate(value) { const d = new Date(value); return Number.isNaN(d.getTime()) ? String(value) : new Intl.DateTimeFormat("en-MY", { timeZone: "Asia/Kuala_Lumpur", dateStyle: "medium", timeStyle: "medium" }).format(d); }
function formatRelative(seconds) { if (!Number.isFinite(seconds)) return "unknown time"; if (seconds < 60) return `${Math.max(0, Math.floor(seconds))} sec`; if (seconds < 3600) return `${Math.floor(seconds / 60)} min`; return `${Math.floor(seconds / 3600)} hr`; }
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]); }

loadDashboard();
setInterval(loadDashboard, 30000);
