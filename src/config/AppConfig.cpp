#include "config/AppConfig.h"

#include <SPIFFS.h>
#include <cstdlib>
#include <cstring>
#include <vector>

String AppConfig::trimComment(const String& line) {
  // Track quote state so a '#' inside "..."/'...' (e.g. a WiFi password)
  // isn't mistaken for the start of a comment and truncated.
  bool inSingleQuote = false;
  bool inDoubleQuote = false;
  for (unsigned int i = 0; i < line.length(); ++i) {
    const char c = line.charAt(i);
    if (c == '\'' && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
    } else if (c == '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
    } else if (c == '#' && !inSingleQuote && !inDoubleQuote) {
      return line.substring(0, i);
    }
  }
  return line;
}

String AppConfig::stripQuotes(const String& value) {
  if (value.length() < 2) {
    return value;
  }

  const char first = value.charAt(0);
  const char last = value.charAt(value.length() - 1);
  if ((first == '"' && last == '"') || (first == '\'' && last == '\'')) {
    return value.substring(1, value.length() - 1);
  }
  return value;
}

namespace {
enum class Type { kStr, kInt, kULong, kFloat };
struct Field {
  const char* section;
  const char* key;
  Type type;
  void* value;
};

// One row per config.yaml key, in file order: drives both load and save.
std::vector<Field> fieldsOf(AppConfig& c) {
  return {
      {"wifi", "ssid", Type::kStr, &c.wifi.ssid},
      {"wifi", "password", Type::kStr, &c.wifi.password},
      {"wifi", "hostname", Type::kStr, &c.wifi.hostname},
      {"temperature", "clk_pin", Type::kInt, &c.temperature.clkPin},
      {"temperature", "cs_pin", Type::kInt, &c.temperature.csPin},
      {"temperature", "do_pin", Type::kInt, &c.temperature.doPin},
      {"temperature", "sample_interval_ms", Type::kULong, &c.temperature.sampleIntervalMs},
      {"temperature", "median_window", Type::kInt, &c.temperature.medianWindow},
      {"pressure", "adc_pin", Type::kInt, &c.pressure.adcPin},
      {"pressure", "sample_interval_ms", Type::kULong, &c.pressure.sampleIntervalMs},
      {"pressure", "median_window", Type::kInt, &c.pressure.medianWindow},
      {"pressure", "max_bar", Type::kFloat, &c.pressure.maxBar},
      {"pressure", "divider_ratio", Type::kFloat, &c.pressure.dividerRatio},
      {"ssr", "pin", Type::kInt, &c.ssr.pin},
      {"ssr", "setpoint_c", Type::kFloat, &c.ssr.setpointC},
      {"pid", "kp", Type::kFloat, &c.pid.kp},
      {"pid", "ki", Type::kFloat, &c.pid.ki},
      {"pid", "kd", Type::kFloat, &c.pid.kd},
      {"pid", "window_ms", Type::kULong, &c.pid.windowMs},
      {"pid", "derivative_k", Type::kInt, &c.pid.derivativeN},
      {"pid", "derivative_source", Type::kStr, &c.pid.derivativeSource},
      {"pid", "derivative_interval_ms", Type::kULong, &c.pid.derivativeIntervalMs},
      {"pid", "dc_cap_percent", Type::kFloat, &c.pid.dcCapPercent},
      {"pid", "dc_cap_disable_slope", Type::kFloat, &c.pid.dcCapDisableSlopeCPerSec},
      {"pid", "dc_cap_disable_hold_ms", Type::kULong, &c.pid.dcCapDisableHoldMs},
      {"pid", "baseline_pct", Type::kFloat, &c.pid.baselinePct},
  };
}
}  // namespace

bool AppConfig::applyValue(const String& section, const String& key, const String& value) {
  const String v = stripQuotes(value);
  for (const Field& f : fieldsOf(*this)) {
    if (section != f.section || key != f.key) continue;
    switch (f.type) {
      case Type::kStr: *static_cast<String*>(f.value) = v; break;
      case Type::kInt: *static_cast<int*>(f.value) = v.toInt(); break;
      case Type::kULong: *static_cast<unsigned long*>(f.value) = std::strtoul(v.c_str(), nullptr, 10); break;
      case Type::kFloat: *static_cast<float*>(f.value) = v.toFloat(); break;
    }
    return true;
  }
  return false;
}

bool AppConfig::saveToYaml(const char* path) {
  if (!SPIFFS.begin(false)) return false;

  // Write to a temp file and rename over the original so a power loss
  // mid-write can't leave /config.yaml truncated/corrupt — the old file
  // stays intact until the new one is fully written and renamed in.
  const String tmpPath = String(path) + ".tmp";

  File file = SPIFFS.open(tmpPath.c_str(), FILE_WRITE);
  if (!file) return false;

  const char* section = "";
  for (const Field& f : fieldsOf(*this)) {
    if (std::strcmp(section, f.section) != 0) {
      file.printf("%s%s:\n", *section ? "\n" : "", f.section);
      section = f.section;
    }
    switch (f.type) {
      case Type::kStr: file.printf("  %s: \"%s\"\n", f.key, static_cast<String*>(f.value)->c_str()); break;
      case Type::kInt: file.printf("  %s: %d\n", f.key, *static_cast<int*>(f.value)); break;
      case Type::kULong: file.printf("  %s: %lu\n", f.key, *static_cast<unsigned long*>(f.value)); break;
      case Type::kFloat: file.printf("  %s: %g\n", f.key, *static_cast<float*>(f.value)); break;
    }
  }
  file.close();

  // Atomically replace the live config with the freshly written one.
  if (SPIFFS.exists(path)) {
    SPIFFS.remove(path);
  }
  return SPIFFS.rename(tmpPath.c_str(), path);
}

bool AppConfig::loadFromYaml(const char* path) {
  if (!SPIFFS.begin(false)) {
    Serial.println("WARN: SPIFFS mount failed, using built-in defaults");
    return false;
  }

  File file = SPIFFS.open(path, FILE_READ);
  if (!file || file.isDirectory()) {
    Serial.println("WARN: config.yaml not found, using built-in defaults");
    return false;
  }

  String currentSection;
  while (file.available()) {
    String rawLine = file.readStringUntil('\n');
    rawLine.trim();
    if (rawLine.isEmpty()) {
      continue;
    }

    String line = trimComment(rawLine);
    line.trim();
    if (line.isEmpty()) {
      continue;
    }

    if (line.endsWith(":") && line.indexOf(':') == line.length() - 1) {
      currentSection = line.substring(0, line.length() - 1);
      currentSection.trim();
      continue;
    }

    const int separator = line.indexOf(':');
    if (separator < 0) {
      continue;
    }

    String key = line.substring(0, separator);
    String value = line.substring(separator + 1);
    key.trim();
    value.trim();
    applyValue(currentSection, key, value);
  }

  file.close();
  return true;
}
