#pragma once

#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

// Serializes the control task (sensors -> PID -> SSR) against the web task
// wherever the latter reads a multi-field snapshot of, or changes, controller
// state. Hold it only for short, non-blocking sections — never across
// network I/O or flash writes, or the heater loop stalls behind it.
inline SemaphoreHandle_t controlMutex() {
  static SemaphoreHandle_t mutex = xSemaphoreCreateMutex();
  return mutex;
}

class ControlLock {
 public:
  ControlLock() { xSemaphoreTake(controlMutex(), portMAX_DELAY); }
  ~ControlLock() { xSemaphoreGive(controlMutex()); }
  ControlLock(const ControlLock&) = delete;
  ControlLock& operator=(const ControlLock&) = delete;
};
