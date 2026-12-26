# Espresso32: reading temperature, duty cycle and pressure

This is for firmware on **another board** that wants to show or log live values from the espresso machine.

## What the app is

An ESP32-S3 inside the espresso machine that:

- reads the boiler temperature (thermocouple) and brew pressure (analog transducer),
- drives the boiler heater through an SSR with a PID controller,
- joins the WiFi network and serves a web dashboard plus a JSON API.

## Protocol

| | |
|---|---|
| Transport | HTTP/1.1 over WiFi, port 80, plain text (no TLS) |
| Address | `http://esp-temp-monitor.local` (mDNS; use the DHCP address if your client cannot resolve .local) |
| Auth | none |
| Format | JSON |
| Model | polling only (no push, WebSocket or MQTT) |

The server handles one request at a time, and it shares the chip with the heater controller. Poll at **2 Hz or slower** (the dashboard does about that) and avoid large requests.

**Only send `GET`.** `POST` on `/api/ssr`, `/api/pid` and `/api/sensor` changes the heater's settings, and nothing asks for a password.

## The values you want

| Value | Where | Notes |
|---|---|---|
| Temperature, smoothed (°C) | `/api/temperature/history`, column 3 | Median, then a 1.5 s low-pass filter. `/api/temperature` only has the raw and median values. |
| Duty cycle (%) | `/api/temperature/history`, column 4, or `pid_output` in `/api/ssr` | 0–100. The PID's output; see the warm-up note below. |
| Pressure, smoothed (bar) | `/api/pressure/history`, column 1 averaged over the last 1 s | The device does not compute this average; the client does. `median` in `/api/pressure` is a ready-made alternative (20 samples, about 1 s of history). |

**Warm-up note:** while the temperature is more than 20 °C below the setpoint, the PID is off and the heater runs at 100 %, but the reported duty does not show that. Column 9 (`pid_enabled`) is `false` then, so show 100 %.

## How to read

History requests take `?since=<ms>` and return only points newer than that. Timestamps are **milliseconds since the machine booted**, not clock time.

Always pass a recent `since`. Without it you get minutes of history (hundreds of KB), which a small board cannot hold.

1. `GET /api/pressure` and take `timestamp` as "now".
2. `GET /api/temperature/history?since=<now - 1000>` and use the last point.
3. `GET /api/pressure/history?since=<now - 1000>` and average column 1.

### `GET /api/pressure`

```json
{"timestamp":2466060,"bar":0.99,"median":1.20,"voltage":0.749,"count":20,"valid":true}
```

### `GET /api/temperature/history?since=…`

```json
{"interval":250,"now":2461698,"points":[
  [1553840,105.00,105.00,105.00,6.4,-0.00,-0.0,6.4,0.0,true,true]
]}
```

| Index | Meaning |
|---|---|
| 0 | timestamp (ms) |
| 1 | raw probe (°C) |
| 2 | median (°C) |
| **3** | **smoothed (°C)** |
| **4** | **duty (%)** |
| 5 | error, setpoint − temperature (°C) |
| 6, 7, 8 | P, I, D terms (duty %) |
| 9 | PID enabled |
| 10 | integrator enabled |

Points are oldest first, roughly every 300 ms. `interval` is nominal, so use the timestamps.

### `GET /api/pressure/history?since=…`

```json
{"interval":50,"now":2466100,"points":[[2466000,1.05,1.20],[2466050,0.99,1.20]]}
```

Each point is `[timestamp_ms, raw_bar, median_bar]`, oldest first, about every 50 ms. Pressure is gauge pressure.

### `GET /api/ssr`

```json
{"on":false,"setpoint":105.0,"pid_output":5.6,"over_temp":false}
```

`on` is the heater's state at this instant (it pulses), and `over_temp` means the safety cutoff has tripped.

## Handling problems

- **Request fails:** the machine is off or out of range. Show "offline" and retry.
- **`points` is empty:** there is no recent valid reading (for example a sensor fault). Don't keep showing the old value as live.
- **`valid` is `false`:** the latest sensor read failed. Single failures happen; treat more than about 1 s as a real fault.
- **`timestamp` goes backwards:** the machine rebooted.

## Example (ESP32, Arduino)

`platformio.ini`:

```ini
lib_deps = bblanchon/ArduinoJson@^7
```

`main.cpp`:

```cpp
#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>

const char* BASE = "http://esp-temp-monitor.local/api";

bool getJson(const String& path, JsonDocument& doc) {
  HTTPClient http;
  http.setConnectTimeout(2000);
  http.setTimeout(2000);
  http.begin(String(BASE) + path);
  // getString(), not getStream(): the history responses are chunked.
  const bool ok = http.GET() == 200 && !deserializeJson(doc, http.getString());
  http.end();
  return ok;
}

void setup() {
  Serial.begin(115200);
  WiFi.begin("YOUR_SSID", "YOUR_PASSWORD");
  while (WiFi.status() != WL_CONNECTED) delay(500);
}

void loop() {
  delay(500);

  JsonDocument now, temp, press;
  if (!getJson("/pressure", now)) { Serial.println("offline"); return; }
  const String since = String(now["timestamp"].as<uint32_t>() - 1000);

  if (!getJson("/temperature/history?since=" + since, temp) ||
      !getJson("/pressure/history?since=" + since, press)) {
    Serial.println("offline");
    return;
  }

  JsonArray t = temp["points"];
  JsonArray p = press["points"];
  if (t.size() == 0 || p.size() == 0) { Serial.println("no recent reading"); return; }

  JsonArray last = t[t.size() - 1];
  const float tempC = last[3];
  const float duty = last[9].as<bool>() ? last[4].as<float>() : 100.0f;

  float sum = 0;
  for (JsonArray point : p) sum += point[1].as<float>();
  const float bar = sum / p.size();

  Serial.printf("%.2f C  %.1f %%  %.2f bar\n", tempC, duty, bar);
}
```
