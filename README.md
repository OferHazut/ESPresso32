# Espresso32

Firmware for an ESP32-S3-based PID temperature controller for an espresso machine boiler, with a built-in web dashboard for live monitoring and tuning.

<p align="center">
  <img src="images/final.jpeg" alt="Espresso machine with Espresso32 controller installed" width="500">
</p>

<p align="center">
  <img src="images/InitialWarmup.jpeg" alt="Dashboard: initial warmup, PID off" width="260">
  <img src="images/NoIntegratorStage.jpeg" alt="Dashboard: approaching setpoint, integrator still off" width="260">
  <img src="images/PID.jpeg" alt="Dashboard: full PID control holding setpoint" width="260">
</p>
<p align="center"><em>Warmup stages on the live dashboard: initial heating (PID off), approach to setpoint (integrator off), and full PID control once at temperature.</em></p>

> **Warning:** this project involves mains voltage. Build it at your own risk.

## What it does

- Reads boiler temperature from a MAX31855 thermocouple amplifier.
- Runs a PID loop (with a linear-regression derivative filter for noise rejection and a duty-cycle cap with slope-based override for fast recovery after flushes) to drive an SSR controlling the heating element.
- Drives a "ready" LED once the temperature has settled near setpoint.
- Serves a live web dashboard (temperature/PID charts, history, CSV export) over WiFi, plus a JSON API.
- Reads config (WiFi credentials, pin assignments, PID gains, etc.) from `config.yaml` on the device's SPIFFS filesystem at boot, falling back to compiled-in defaults.
- Reads brew pressure from a 0–1.6 MPa analog transducer (after the pump) and charts raw, median and moving-average pressure on the dashboard — see [Pressure sensing](#pressure-sensing).

## Code layout

- `src/main.cpp` — setup/loop, wiring the modules below together, plus a watchdog and a stuck-PID auto-restart safeguard.
- `include/config`, `src/config` — `AppConfig`: default settings and the `config.yaml` loader/saver.
- `include/control`, `src/control` — control logic: `PidController`, `LinearDerivativeFilter`, `SsrController` (PID + duty cycle → SSR pin), `DcCapOverride` (bypass the duty cycle cap on fast temperature drops), `ReadyHysteresis` (ready-LED state machine).
- `include/sensing`, `src/sensing` — `TemperatureSensor` (MAX31855) and `PressureSensor` (analog transducer), both built on a shared `SensingBase` sampling/median-filter helper.
- `include/models` — plain telemetry structs (`TemperatureTelemetry`, `PressureTelemetry`).
- `include/server`, `src/server` — `TelemetryServer`: WiFi connection, HTTP server, JSON/CSV APIs, and in-memory history ring buffers.
- `data/` — the web dashboard (`index.html`, `app.js`, `styles.css`, using Chart.js from a CDN) and the runtime `config.yaml`, both flashed to the device's SPIFFS partition.
- `test/` — Unity tests for the control-logic modules, run on the `native` PlatformIO environment (no hardware needed).

## Building & flashing

Requires [PlatformIO](https://platformio.org/).

```sh
# Edit data/config.yaml with your WiFi credentials first (see below).
pio run -t upload          # build and flash firmware
pio run -t uploadfs        # upload data/ (dashboard + config.yaml) to SPIFFS
pio device monitor         # serial log at 115200 baud
```

Run the native unit tests (control logic only, no hardware):

```sh
pio test -e native
```

## Configuration

Before flashing, set your WiFi network in `data/config.yaml`:

```yaml
wifi:
  ssid: "YOUR_WIFI_SSID"
  password: "YOUR_WIFI_PASSWORD"
```

This file is uploaded to the device's filesystem via `pio run -t uploadfs` and is read at boot; it is not compiled into the firmware. `include/config/AppConfig.h` holds compiled-in fallback defaults (used only if `config.yaml` fails to load) along with default pin assignments and PID gains — adjust to match your wiring/hardware if it differs from the pins documented in that file.

## Hardware

Built for a `4d_systems_esp32s3_gen4_r8n16` board. Default pin mapping (see `include/config/AppConfig.h` and the sensing/control headers):

| Signal | Pin |
| --- | --- |
| MAX31855 CLK / CS / DO | 11 / 12 / 13 |
| SSR control | 10 |
| Ready LED | 2 |
| Pressure sensor signal (via 2/3 voltage divider) | 4 |

Power to the machine itself is switched by a Switcher smart plug, so it can be turned on remotely from a phone before getting home — the controller then takes over boiler regulation once it's powered up.

<p align="center">
  <img src="images/switcher.jpeg" alt="Switcher smart plug used to power the machine on remotely" width="300">
</p>

## Pressure sensing

A 0–1.6 MPa (0–16 bar) transducer is teed into the line **after the pump** (between the pump outlet and the boiler), so it reads the pressure the pump delivers to the group.

<p align="center">
  <img src="images/pressure_sensor.jpeg" alt="Pressure transducer teed into the line after the Ulka pump, plumbed with push-in fittings and a 4/6mm tube" width="500">
</p>

### Wiring

The transducer has three wires: **Vin (5V)**, **GND** and **Vout**. It outputs 0.5 V at 0 bar and 4.5 V at 16 bar, which is above the ESP32's 3.3 V ADC limit — so Vout goes through a 2/3 voltage divider before reaching the pin. **Never connect Vout straight to the ESP32.**

```
Sensor Vout ──[ R1 10k ]──┬─────────┬── GPIO4
                          │         │
                      [ R2 20k ]  [ C 30nF ]
                          │         │
                         GND ───────┘  (shared with the ESP32 and the sensor)
```

- R1 = 10 kΩ, R2 = 20 kΩ → R2 / (R1 + R2) = 0.667. 4.5 V → 3.0 V at the pin.
- C = 30 nF from the pin to GND, in parallel with R2 (I used 3 × 10 nF in parallel; 100 nF would also work). With the divider's 6.7 kΩ source resistance that's a ~0.2 ms low-pass (~800 Hz): it filters ADC/electrical noise and steadies the ADC input, but is fast enough that real pump pulsation and pressure changes pass through.
- The sensor and the ESP32 are both fed from the same 5V supply and share ground.
- Set `pressure.divider_ratio` in `data/config.yaml` to your actual ratio (default `0.667`). `max_bar` is `16.0` for a 1.6 MPa sensor.

**Sanity check:** with the sensor at atmospheric pressure, the divider output should be ≈ 0.33 V (sensor ≈ 0.5 V) and the reading ≈ 0 bar. Mine measured 0.32 V and averaged about −0.15 bar, within the sensor's zero tolerance. If you read exactly −2.00 bar / 0.000 V, the sensor isn't powered or its signal isn't reaching the pin — the serial log prints a `WARN` line in that case.

Readings are gauge pressure (bar above atmospheric), the same scale espresso machines and OPV settings use. Each sample averages 16 calibrated ADC reads and goes through a 20-sample median; the dashboard adds an adjustable moving average. The raw line ripples by a few tenths of a bar — that's mostly real vibration-pump pulsation, not electrical noise.

<p align="center">
  <img src="images/pressure_chart.png" alt="Dashboard pressure chart: raw, median and 1 s moving average during a blind-basket test reaching about 9 bar" width="700">
</p>
<p align="center"><em>Blind-basket test after tuning the OPV: line pressure at rest (~1.2 bar), a ~9 bar plateau with the pump running, then a slow bleed-down. Blue is raw, purple the median, red the 1 s moving average.</em></p>

### Plumbing

I followed GaggiMate's approach and made a few ordering mistakes along the way — there are certainly more elegant ways to do this — but the chain that ended up working, from the pump outlet:

1. A **1/8" brass tee (female–female–male)** inserted in the pump-to-boiler line.
2. A **PL6-01 push-in elbow** (6mm tube ↔ 1/8" thread) screwed into the tee.
3. A short **4mm ID / 6mm OD tube** between the push-in fittings.
4. A **PLF6-02 push-in elbow** (6mm tube ↔ 1/4" female thread) on the sensor end.
5. The **0–1.6 MPa pressure transducer**.

Use PTFE tape on the threaded joints, and check for leaks with a blind basket before closing the machine — the line sees the full pump/OPV pressure. With a blind basket I used the readings to retune the OPV to about 9 bar.

## Bill of Materials

> **Tip:** search for each part independently on AliExpress to find a better price. The links below are examples, and listings, sellers and prices change.

### Insulation & thermal materials

- [Noise insulation foam 50cm × 200cm × 5mm](https://www.aliexpress.com/item/1005007864118122.html) — **aluminum foil backing caused electrical shorts; had to peel it off. Look for an alternative product without foil.** Size was more than enough
- [Red silicone closed-cell heat insulation for boiler, 250mm × 250mm × 3mm, up to 250°C](https://www.aliexpress.com/item/1005007139747645.html) — **rated for boiler temperatures; 3mm thickness (could try 2mm for easier fitting in some areas)**
- [Silicone heat insulation mat, 200mm × 250mm × 5mm](https://www.aliexpress.com/item/1005009325127764.html)  **rated for boiler temperatures**
- [Vinyl film, 50cm × 152cm](https://www.aliexpress.com/item/1005010632259965.html) — to wrap the machine from the outside, was quite easy to apply, **size is more than enough**

### Electrical components & wiring

- [FDD 1.25-250 connectors, 10 pairs](https://www.aliexpress.com/item/1005008784415035.html) — plus electrical cables and 5V charger for the main switch and board power
- [Jumper wires, 10cm](https://www.aliexpress.com/item/4000203371860.html)
- [Capacitors](https://www.aliexpress.com/item/1005006418528392.html) — placed one on the temperature probe for noise filtering
- [220VAC to 5VDC power supply module](https://www.aliexpress.com/item/1005013286169141.html) — powers the ESP32 board and the pressure sensor

### Sensors

- [M3 6×6.8mm bolt hex FTARB03 K-type thermocouple probe](https://www.aliexpress.com/item/1005004948080451.html) — fits the boiler opening
- [MAX31855 thermocouple amplifier board](https://www.aliexpress.com/item/1005006635665601.html) — **note: I also bought a pre-assembled version with probe before finding the individual M3 probe that fits the boiler**

### Pressure sensing & plumbing

- [Pressure transducer 0–1.6 MPa, 5V, 0.5–4.5V output](https://www.aliexpress.com/item/1005005510454084.html) — three wires: Vin, GND, Vout. See [Pressure sensing](#pressure-sensing) for the divider
- [Brass pipe fitting, female–female–male 1/8"](https://www.aliexpress.com/item/1005005102778043.html) — tee inserted after the pump
- [PL6-01 push-in elbow fitting (6mm ↔ 1/8")](https://www.aliexpress.com/item/1005002233659076.html) — into the tee
- PLF6-02 push-in elbow fitting (6mm ↔ 1/4" female) — on the sensor end
- [Tube 4mm ID × 6mm OD](https://www.aliexpress.com/item/32890324491.html) — connects the push-in fittings
- Voltage divider: 10 kΩ + 20 kΩ resistors, plus 30 nF (3 × 10 nF) across the 20 kΩ for filtering

### Main controller

- [ESP32-S3 N16R8 board](https://www.aliexpress.com/item/1005008201847680.html) — built for 4d_systems_esp32s3_gen4_r8n16

### SSR & boiler

- [SSR 40DA solid-state relay](https://www.aliexpress.com/item/1005005943909513.html) — drives the heating element
- Optional: [Red O-rings for Rancilio boiler, OD 82mm × 3.5mm, 5pcs](https://www.aliexpress.com/item/1005005409190788.html) — **these fit properly in case you open the boiler for cleaning and need to replace the original one** 

## Development

<p align="center">
  <img src="images/boiler_insulation.jpeg" alt="Boiler with thermocouple and SSR wiring installed, insulation being fitted" width="400">
  <img src="images/first_temperature_demo.jpeg" alt="Bench setup during early development, first live temperature chart" width="400">
</p>
<p align="center"><em>Fitting the thermocouple, SSR wiring, and boiler insulation; early bench testing with the first live temperature readout.</em></p>

## License

Copyright (C) 2026 OferHazut. Licensed under the [GNU GPL v3.0](LICENSE) or later, without any warranty.
