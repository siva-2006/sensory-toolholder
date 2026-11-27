# Sensory Pro Monitor — Wireless CNC Tool Holder Vibration Analysis System

An industrial-grade, real-time wireless vibration monitoring and dynamic spindle diagnostic system. Built for instrumented CNC milling/lathe tool holders powered by an ESP32 microcontroller and a high-frequency TE Connectivity 830M1-0100 piezoelectric MEMS accelerometer.

Streaming live acceleration at **40,000 samples/sec (40 kHz)** over low-latency WebSockets directly to an interactive browser-based HMI dashboard.

---

## Key Features

- **40 kHz High-Speed Acquisition**: Hardware-locked 25 µs sampling stream directly from the TE 830M1 piezoelectric accelerometer via ESP32 hardware timers.
- **Dual Live Graphics**:
  - **Time Domain Waveform**: 1-second rolling window (40,000 points) rendered at 60 FPS via uPlot with peak-conserving min/max envelope downsampling.
  - **Frequency Spectrum (0 to 20 kHz Nyquist)**: High-speed 4096-point Cooley-Tukey Radix-2 FFT with Hann windowing and parabolic peak interpolation for sub-Hz spindle speed detection.
- **Auto-Zero DC Blocker**: 1st-order IIR high-pass filter ($R = 0.99981$, $f_c \approx 1.2\text{ Hz}$) that automatically zeroes high-G transient shock and preload clamping offsets within 0.2s without degrading vibration frequencies $\ge 5\text{ Hz}$.
- **Speed Run Data Logger**:
  - Record calibrated vibration data for specific spindle rotation speeds (e.g. 500, 1200, 2400, 3000 RPM).
  - One-click `⚡ Auto-Detect` reads the live spindle fundamental peak ($1\times \text{RPM}$) directly from the FFT.
  - Preset intervals (5s, 10s, 30s, 60s) or continuous manual logging with live sample counters and progress indicators.
- **Automated ISO 10816-3 PDF Report Generator**:
  - Generates downloadable engineering test certification reports containing the full time series envelope, 50ms zoomed cycle view, and log-scale frequency spectrum up to the 20 kHz Nyquist limit.
  - Automated dynamic balance and ISO 10816 severity classification.
- **Full HD 60 FPS Video Recorder**: Integrated in-browser screen recorder outputting directly to `.webm`.
- **Side-by-Side (Split View) Layout**: Single-frame side-by-side mode designed for dual-chart screen recording without page scrolling.

---

## Hardware Architecture

```
[ CNC Spindle / Machine ]
          │
  [ Tool Holder ] ── (TE Connectivity 830M1-0100 Piezoelectric Accelerometer)
          │
  [ ESP32 MCU ]  ── 40 kHz ADC / SPI Sampling ── Timer Interrupt
          │
   (WiFi AP / WS :81)
          │  40,000 samples/sec binary stream
          ▼
 [ Sensory Pro Monitor Web Dashboard (Vite + Vanilla JS + uPlot) ]
```

### Sensor Specifications:
- **Sensor**: TE Connectivity 830M1-0100
- **Type**: Single-axis Piezoelectric MEMS Accelerometer
- **Dynamic Range**: $\pm 100\text{ g}$
- **Sensitivity**: $13.79\text{ mV/g}$ (Nominal $12.5\text{ mV/g} \pm 10\%$)
- **Frequency Response**: $2\text{ Hz to } 15{,}000\text{ Hz}$
- **Hardware Bias**: $1.65\text{ V}$ ($V_{DD} / 2$, ADC 2048)

---

## Project Structure

```
├── firmware/
│   └── esp32_sensor_wifi/
│       └── esp32_sensor_wifi.ino     # ESP32 Arduino firmware (WiFi AP + WebSocket server :81)
├── src/
│   ├── main.js                       # DSP pipeline, WebSocket client, UI controller
│   ├── fft.js                        # Radix-2 Cooley-Tukey FFT implementation
│   ├── reportPdf.js                  # Canvas-to-PDF generator (0-20 kHz log spectrum & time series)
│   └── style.css                     # Industrial dark HMI theme & responsive layouts
├── public/
│   ├── logo.svg
│   ├── icons.svg
│   └── favicon.svg
├── index.html                        # Main dashboard HTML layout
├── package.json
└── vite.config.js
```

---

## Getting Started

### 1. Frontend Dashboard Setup
Requires Node.js (v18 or higher):

```bash
# Install dependencies
npm install

# Start local development server
npm run dev
```

Open `http://localhost:5173` in any modern browser (Chrome, Edge, or Brave recommended).

### 2. ESP32 Firmware Setup
1. Open `firmware/esp32_sensor_wifi/esp32_sensor_wifi.ino` in Arduino IDE or PlatformIO.
2. Ensure you have installed:
   - `WebSocketsServer` by Markus Sattler
   - `WiFi` library (ESP32 core)
3. Connect your ESP32 board and flash the sketch.
4. The ESP32 will host a WiFi Access Point (`ESP32_Sensor`, default IP `192.168.4.1`, WebSocket port `81`).
5. Connect your laptop to the `ESP32_Sensor` WiFi network, open the dashboard, and click **`Connect`**.

---

## Building for Production

```bash
npm run build
```
Generates optimized static assets in the `dist/` directory ready to be served by any static web server or embedded directly into the ESP32 SPIFFS filesystem.

---

## License
Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License. See the [LICENSE](LICENSE) file for full details. Developed for advanced spindle health diagnostics and sensor-integrated tool holder research.
