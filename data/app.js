var $ = function (id) { return document.getElementById(id); };
var pidForm = $("pidForm");
var sensorForm = $("sensorForm");
var setpointEl = $("ssrSetpoint");
var historyLenEl = $("historyLen");
var pressureAvgEl = $("pressureAvgWindow");

// --- Settings fields -------------------------------------------------------
// Every field's `name` is its API key, so forms post and fill themselves. A
// field stays dirty from its first edit until its Apply succeeds, so the
// periodic refresh never overwrites an edit in progress.
var dirty = new Set();
document.addEventListener("input", function (e) { if (e.target.name) dirty.add(e.target.name); });

function fill(form, data) {
  Array.prototype.forEach.call(form.elements, function (el) {
    if (el.name in data && !dirty.has(el.name) && document.activeElement !== el) el.value = data[el.name];
  });
}

function post(url, body) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body
  });
}

// The device validates every value and answers 400 with the allowed ranges.
function submitForm(form, url, onSaved) {
  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    var msg = form.querySelector(".msg");
    var fields = Array.prototype.filter.call(form.elements, function (el) { return el.name; });
    if (fields.some(function (el) { return el.value === ""; })) { msg.textContent = "Fill in every field."; return; }
    try {
      var res = await post(url, new URLSearchParams(new FormData(form)));
      msg.textContent = res.ok ? "" : await res.text();
      if (res.ok) {
        fields.forEach(function (el) { dirty.delete(el.name); });
        fill(form, await res.json());
        if (onSaved) onSaved();
      }
    } catch (err) {
      msg.textContent = "Couldn't reach the machine. Check WiFi and try again.";
    }
  });
}
submitForm(pidForm, "/api/pid");
submitForm(sensorForm, "/api/sensor", updateLatency);

var setpointTimer = null;
setpointEl.addEventListener("input", function () {
  clearTimeout(setpointTimer);
  setpointTimer = setTimeout(function () {
    var sp = parseFloat(setpointEl.value);
    if (!(sp >= 0 && sp <= 145)) return;
    post("/api/ssr", "setpoint=" + sp).then(function (res) { if (res.ok) dirty.delete("setpoint"); });
  }, 500);
});

$("pidReset").addEventListener("click", function () {
  if (confirm("Clear the PID's accumulated integral/derivative memory? Tunings are kept.")) post("/api/pid", "reset=1");
});

function updateLatency(ms) {
  if (ms === undefined) ms = $("sensorSampleInterval").value * $("sensorMedianWindow").value;
  if (ms >= 0) $("sensorLatencyReadout").textContent = "≈ " + Math.round(ms) + "ms latency";
}
sensorForm.addEventListener("input", function () { updateLatency(); });

// --- Charts ----------------------------------------------------------------
function lineChart(id, datasets, scales) {
  return new Chart($(id), {
    type: "line",
    data: {
      labels: [],
      datasets: datasets.map(function (d) {
        return Object.assign({ data: [], borderWidth: 1.5, tension: 0, pointRadius: 0 }, d);
      })
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      scales: Object.assign({ x: { ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 10 } } }, scales)
    }
  });
}

var tempChart = lineChart("tempChart", [
  // Lower `order` draws on top: noisy probe at the back, filtered in front.
  { label: "Probe °C", borderColor: "#d97706", order: 3 },
  { label: "Median °C", borderColor: "#3b82f6", order: 2 },
  { label: "Filtered °C", borderColor: "#0f766e", borderWidth: 2, order: 1 },
  { label: "Duty %", borderColor: "#9333ea", yAxisID: "yDuty", order: 4 },
  // Smoothed pressure in deci-bar, so 9 bar sits at 90 on the duty axis.
  { label: "Pressure dBar", borderColor: "#dc2626", borderWidth: 2, yAxisID: "yDuty", order: 0 }
], {
  // Declared first: datasets without a yAxisID use the first y scale.
  y: { title: { display: true, text: "°C" } },
  yDuty: { min: 0, max: 100, position: "right", grid: { drawOnChartArea: false }, title: { display: true, text: "Duty % / dBar" } }
});

var pidDiagChart = lineChart("pidDiagChart", [
  { label: "Error °C", borderColor: "#dc2626", yAxisID: "yError" },
  { label: "P term", borderColor: "#16a34a", yAxisID: "yTerms" },
  { label: "I term", borderColor: "#d97706", yAxisID: "yTerms" },
  { label: "D term", borderColor: "#2563eb", yAxisID: "yTerms" }
], {
  yError: { position: "left", title: { display: true, text: "Error °C" } },
  yTerms: { position: "right", grid: { drawOnChartArea: false }, title: { display: true, text: "P / I / D terms (duty %)" } }
});

var pressureChart = lineChart("pressureChart", [
  // Lower `order` draws on top: the average stays visible over the raw noise.
  { label: "Raw bar", borderColor: "#2563eb", order: 3 },
  { label: "Median bar", borderColor: "#7c3aed", borderWidth: 2, order: 2 },
  { label: "Avg bar", borderColor: "#dc2626", borderWidth: 3, order: 1 }
], {});

// Points newer than the Window slider's span, ending at the newest point.
function windowSlice(pts) {
  var from = pts[pts.length - 1][0] - historyLenEl.value * 1000;
  var i = 0;
  while (pts[i][0] < from) i++;
  return pts.slice(i);
}

// Sets the chart's x labels (seconds before the newest point) and one dataset
// per column index in `cols`.
function draw(chart, slice, cols) {
  var last = slice[slice.length - 1][0];
  chart.data.labels = slice.map(function (p) { return ((p[0] - last) / 1000).toFixed(1) + "s"; });
  cols.forEach(function (c, i) { chart.data.datasets[i].data = slice.map(function (p) { return p[c]; }); });
  chart.update("none");
}

function badge(id, text, cls) {
  $(id).textContent = text;
  $(id).className = "badge " + cls;
}

// Temperature points: [ts, probe, median, filtered, duty, error, p, i, d, pidEnabled, integratorEnabled]
function renderTemp(pts) {
  if (!pts.length) return;
  var s = windowSlice(pts);
  draw(tempChart, s, [1, 2, 3, 4]);
  tempChart.data.datasets[4].data = deciBarAt(s);
  tempChart.update("none");
  draw(pidDiagChart, s, [5, 6, 7, 8]);
  var p = s[s.length - 1];
  var probes = s.map(function (q) { return q[1]; });
  $("tempStatus").textContent =
    "Probe " + p[1].toFixed(1) + " °C | Median " + p[2].toFixed(1) + " °C | Filtered " + p[3].toFixed(1) +
    " °C | Window min " + Math.min.apply(null, probes).toFixed(1) + " / max " + Math.max.apply(null, probes).toFixed(1) + " °C";
  $("pidDiagStatus").textContent =
    "Error " + p[5].toFixed(2) + " °C | P " + p[6].toFixed(1) + " | I " + p[7].toFixed(1) + " | D " + p[8].toFixed(1);
  $("meta").textContent = s.length + " points shown | " + historyLenEl.value + "s window | Uptime " + Math.round(p[0] / 1000) + "s";
  badge("pidStatusLabel", p[9] ? "PID: ON" : "PID: OFF", p[9] ? "on" : "");
  badge("integratorStatusLabel", p[10] ? "Integrator: ON" : "Integrator: OFF", p[10] ? "on" : "");
}

// Pressure points: [ts, bar, median]; adds a trailing time-window average as p[3].
function averagePressure(pts) {
  var winMs = Math.max(0.1, parseFloat(pressureAvgEl.value) || 1) * 1000;
  var avg = [], start = 0, sum = 0;
  for (var i = 0; i < pts.length; i++) {
    sum += pts[i][1];
    while (pts[i][0] - pts[start][0] > winMs) sum -= pts[start++][1];
    avg.push([pts[i][0], pts[i][1], pts[i][2], sum / (i - start + 1)]);
  }
  return avg;
}

// Averaged pressure ×10 at each temperature point's time (both use the device
// clock); null where there is no reading within the last second.
function deciBarAt(tempSlice) {
  var avg = averagePressure(pressurePts), i = -1;
  return tempSlice.map(function (t) {
    while (i + 1 < avg.length && avg[i + 1][0] <= t[0]) i++;
    return i >= 0 && t[0] - avg[i][0] <= 1000 ? avg[i][3] * 10 : null;
  });
}

function renderPressure(pts) {
  if (!pts.length) return;
  var avg = averagePressure(pts);
  var s = windowSlice(avg);
  draw(pressureChart, s, [1, 2, 3]);
  var p = s[s.length - 1];
  $("pressureStatus").textContent =
    "Pressure " + p[1].toFixed(2) + " bar | Median " + p[2].toFixed(2) + " bar | Avg " + p[3].toFixed(2) + " bar";
}

var tempPts = [], pressurePts = [];

historyLenEl.addEventListener("input", function () {
  $("historyLenVal").textContent = historyLenEl.value;
  renderTemp(tempPts);
  renderPressure(pressurePts);
});

try { pressureAvgEl.value = localStorage.getItem("pressureAvgWindow") || pressureAvgEl.value; } catch (e) {}
pressureAvgEl.addEventListener("input", function () {
  try { localStorage.setItem("pressureAvgWindow", pressureAvgEl.value); } catch (e) {}
  renderPressure(pressurePts);
  renderTemp(tempPts);
});

// --- Polling ---------------------------------------------------------------
var MAX_HISTORY_MS = 600000;  // the Window slider's max

// Appends only points newer than the cache's last one. If the device clock
// ("now") is behind that point, it rebooted: start the cache over.
async function fetchHistory(url, cache) {
  var since = cache.length ? cache[cache.length - 1][0] : 0;
  var res = await fetch(url + "?since=" + since);
  if (!res.ok) throw new Error(res.status);
  var data = await res.json();
  if (!cache.length || data.now < since) return data.points;
  cache = cache.concat(data.points);
  var from = cache[cache.length - 1][0] - MAX_HISTORY_MS, i = 0;
  while (cache[i][0] < from) i++;
  return i ? cache.slice(i) : cache;
}

async function getJson(url) {
  var res = await fetch(url);
  if (!res.ok) throw new Error(res.status);
  return res.json();
}

var OFFLINE = "Can't reach the machine. Retrying; last readings stay on the charts.";
var tick = 0;

async function refresh() {
  try {
    pressurePts = await fetchHistory("/api/pressure/history", pressurePts);
    tempPts = await fetchHistory("/api/temperature/history", tempPts);
    if (tempPts.length) renderTemp(tempPts); else $("tempStatus").textContent = "Collecting data…";

    var ssr = await getJson("/api/ssr");
    $("ssrIndicator").className = "ssr-dot" + (ssr.on ? " on" : "");
    $("ssrLabel").textContent = ssr.over_temp ? "OVER-TEMP: heater off" : ssr.on ? "SSR on" : "SSR off";
    $("ssrLabel").className = ssr.over_temp ? "strong alarm" : "strong";
    fill({ elements: [setpointEl] }, ssr);

    var pid = await getJson("/api/pid");
    fill(pidForm, pid);
    var onMs = Math.round(pid.output / 100 * pid.window_ms);
    $("pidOutput").textContent = "PID " + pid.output.toFixed(1) + "% (" + onMs + " / " + pid.window_ms + " ms)";
    badge("dcCapBypassLabel", pid.dc_cap_bypassed ? "Cap: BYPASSED" : "Cap: ACTIVE", pid.dc_cap_bypassed ? "warn" : "");
    $("slopeReadout").textContent = "Slope: " + pid.slope_c_per_sec.toFixed(3) + "°C/s";

    // Sensor settings only change from this page: poll them every ~5 s.
    if (tick++ % 10 === 0) {
      var sensor = await getJson("/api/sensor");
      fill(sensorForm, sensor);
      updateLatency(sensor.median_latency_ms);
    }

    if (pressurePts.length) renderPressure(pressurePts); else $("pressureStatus").textContent = "Collecting data…";
  } catch (e) {
    $("tempStatus").textContent = OFFLINE;
  }
}

// One request chain at a time (the ESP32 serves requests one by one), and
// none while the tab is hidden.
async function loop() {
  if (!document.hidden) await refresh();
  setTimeout(loop, 500);
}
loop();
