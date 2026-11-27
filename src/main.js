import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { FFT } from './fft.js';
import { generatePdfReport } from './reportPdf.js';

// System Constants
const V_REF = 3.3; 
const ADC_MAX = 4095;
const TRUE_SAMPLE_RATE = 40000; // Locked 40kHz hardware sampling rate
const FFT_SIZE = 4096;          // 4096 points = ~102.4ms window

// DOM Elements
const wsUrlInput = document.getElementById('wsUrl');
const connectBtn = document.getElementById('connectBtn');
const tareBtn = document.getElementById('tareBtn');
const calBtn = document.getElementById('calBtn');
const filterBtn = document.getElementById('filterBtn');
const exportBtn = document.getElementById('exportBtn');
const freqValueEl = document.getElementById('freqValue');
const signalFreqValueEl = document.getElementById('signalFreqValue');
const peakMagValueEl = document.getElementById('peakMagValue');
const maxValueEl = document.getElementById('maxValue');
const minValueEl = document.getElementById('minValue');
const biasVoltageValueEl = document.getElementById('biasVoltageValue');
const rawAdcValueEl = document.getElementById('rawAdcValue');
const chartEl = document.getElementById('uplotChart');
const fftChartEl = document.getElementById('fftChart');

// State
let ws = null;
let isConnected = false;
let maxSamples = 40000; // Store last 40,000 samples for the graph (1 second at 40kHz)
let allSamples = [];    // For CSV exporting
let totalSamplesCount = 0;
let gOffset = 0;        // Calibration tare offset
let isFilterEnabled = true;
let p1 = null, p2 = null; // Filter history for despiking
let lpfPrev = null;       // Low-pass filter memory
let isDcBlockerEnabled = localStorage.getItem('dc_blocker_enabled') !== 'false'; // Auto-Zero DC Blocker (Default: ON)
let dcBlockerX = null;
let dcBlockerY = null;

// Sensitivity & Calibration Management
const DEFAULT_SENSITIVITY = 0.01379; // 13.79 mV/g calibrated to 1.00g reference shaker
let storedSens = parseFloat(localStorage.getItem('cal_sensitivity'));
// If stored value is corrupted or outside physical sensor bounds (11 to 16.5 mV/g), reset to 13.79 mV/g!
let sensitivity = (storedSens >= 0.011 && storedSens <= 0.0165) ? storedSens : DEFAULT_SENSITIVITY;
localStorage.setItem('cal_sensitivity', sensitivity.toFixed(5));

let currentPeakFftMag = 1.0;
let currentPeakFreq = 0.0;
let latestAdcVal = 2048; // Live ADC tracking for UI bias monitoring

// Speed Run Data Logger State
const speedLoggerBar = document.getElementById('speedLoggerBar');
const targetRpmInput = document.getElementById('targetRpmInput');
const autoDetectRpmBtn = document.getElementById('autoDetectRpmBtn');
const detectedRpmText = document.getElementById('detectedRpmText');
const speedLogIntervalSelect = document.getElementById('speedLogIntervalSelect');
const speedLogRecordBtn = document.getElementById('speedLogRecordBtn');
const speedLogRecordBtnText = document.getElementById('speedLogRecordBtnText');
const speedLogStatusBadge = document.getElementById('speedLogStatusBadge');
const speedLogTimer = document.getElementById('speedLogTimer');
const speedLogSampleCount = document.getElementById('speedLogSampleCount');
const speedLogPeakG = document.getElementById('speedLogPeakG');
const speedLogProgressFill = document.getElementById('speedLogProgressFill');

let speedLogIsRecording = false;
let speedLogBuffer = []; // Flattened [time0, val0, time1, val1, ...] for low-memory high-speed storage
let speedLogStartTime = 0;
let speedLogStartSimTime = 0;
let speedLogIntervalSec = 5;
let speedLogTargetRpm = 1200;
let speedLogMaxG = -Infinity;
let speedLogMinG = Infinity;
let speedLogSumSq = 0;
let speedLogUiInterval = null;

// PDF Report Prompt Modal Elements
const pdfPromptModal = document.getElementById('pdfPromptModal');
const closePdfPromptBtn = document.getElementById('closePdfPromptBtn');
const promptCsvOnlyBtn = document.getElementById('promptCsvOnlyBtn');
const promptPdfAndCsvBtn = document.getElementById('promptPdfAndCsvBtn');
const promptRpmVal = document.getElementById('promptRpmVal');
const promptFreqVal = document.getElementById('promptFreqVal');
const promptDurationVal = document.getElementById('promptDurationVal');
const promptSamplesVal = document.getElementById('promptSamplesVal');

// Insecure Content (Mixed Content) Modal Elements
const insecureContentModal = document.getElementById('insecureContentModal');
const closeInsecureModalBtn = document.getElementById('closeInsecureModalBtn');
const insecureReloadBtn = document.getElementById('insecureReloadBtn');
const insecureRetryBtn = document.getElementById('insecureRetryBtn');
const copySettingsUrlBtn = document.getElementById('copySettingsUrlBtn');
const insecureHelpBtn = document.getElementById('insecureHelpBtn');
const chromeSettingsUrlInput = document.getElementById('chromeSettingsUrlInput');

let lastCompletedRun = null;

// --- Time Domain Chart (uPlot) ---
let timeData = [];
let valData = [];
const timeChartData = [timeData, valData];

const timeChartOpts = {
  width: chartEl.clientWidth || 800,
  height: 320,
  scales: {
    y: {
      range: (u, dataMin, dataMax) => {
        // Keep a minimum view range of at least -1.5g to +1.5g so that
        // 1-bit ADC quantization noise (0.06g) doesn't visually explode to fill the screen
        let min = dataMin != null ? dataMin : -1.5;
        let max = dataMax != null ? dataMax : 1.5;
        if (max - min < 3.0) {
          const mid = (max + min) / 2;
          return [mid - 1.5, mid + 1.5];
        }
        return [min - 0.2, max + 0.2];
      }
    }
  },
  axes: [
    { stroke: "#94a3b8", grid: { stroke: "rgba(255,255,255,0.08)", width: 1 } },
    { stroke: "#94a3b8", grid: { stroke: "rgba(255,255,255,0.08)", width: 1 }, size: 60 }
  ],
  series: [
    {},
    {
      label: "Acceleration (g)",
      stroke: "#10b981",
      width: 1
    }
  ]
};

const uplot = new uPlot(timeChartOpts, timeChartData, chartEl);

// --- Frequency Domain Chart (FFT Spectrum) ---
const fft = new FFT(FFT_SIZE);
fft.initFrequencies(TRUE_SAMPLE_RATE);

const fftFreqs = Array.from(fft.frequencies);
const fftMags = new Array(fft.halfSize).fill(0);
const fftChartData = [fftFreqs, fftMags];

const fftChartOpts = {
  width: fftChartEl.clientWidth || 800,
  height: 320,
  scales: {
    x: { time: false }
  },
  axes: [
    {
      stroke: "#94a3b8",
      grid: { stroke: "rgba(255,255,255,0.08)", width: 1 },
      values: (u, vals) => vals.map(v => v >= 1000 ? (v / 1000).toFixed(1) + "k" : v.toFixed(0))
    },
    {
      stroke: "#94a3b8",
      grid: { stroke: "rgba(255,255,255,0.08)", width: 1 },
      size: 60
    }
  ],
  series: [
    { label: "Frequency (Hz)" },
    {
      label: "Amplitude (g)",
      stroke: "#38bdf8",
      width: 1.5,
      fill: "rgba(56, 189, 248, 0.15)"
    }
  ]
};

const fftUplot = new uPlot(fftChartOpts, fftChartData, fftChartEl);

// Responsive & Dynamic Layout Resizing
function resizeCharts() {
  const isSideBySide = document.body.classList.contains('layout-side-by-side');
  const w1 = chartEl.clientWidth || (isSideBySide ? 500 : 800);
  const w2 = fftChartEl.clientWidth || (isSideBySide ? 500 : 800);

  let h = 320;
  if (isSideBySide) {
    const availH = window.innerHeight - 56 - 95 - 40 - 55; // topbar - kpi - paddings - headers
    h = Math.max(260, Math.min(520, availH));
  }

  uplot.setSize({ width: w1, height: h });
  fftUplot.setSize({ width: w2, height: h });
}

window.addEventListener("resize", resizeCharts);

let lastTime = performance.now();
let lastFftTime = performance.now();
let samplesThisSecond = 0;

function connect() {
  const url = wsUrlInput.value.trim();
  if (!url) return;

  const isHttps = window.location.protocol === 'https:';
  const isWsInsecure = url.toLowerCase().startsWith('ws://');

  try {
    ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      isConnected = true;
      closeInsecureContentModal();
      connectBtn.textContent = 'Disconnect';
      connectBtn.classList.replace('primary', 'secondary');
      document.getElementById('connStatus').classList.add('connected');
      document.getElementById('connLabel').textContent = 'CONNECTED — ESP32_Sensor';
      exportBtn.disabled = false;
      
      if (insecureHelpBtn) {
        insecureHelpBtn.classList.add('allowed');
        insecureHelpBtn.title = 'Insecure Content Allowed: ESP32 Connected';
        insecureHelpBtn.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2.5" stroke-linecap="round"><path d="M20 6L9 17l-5-5"/></svg>
          <span>WS Allowed</span>
        `;
      }
      
      // Reset DSP filter history on fresh connection
      p1 = null;
      p2 = null;
      lpfPrev = null;
      dcBlockerX = null;
      dcBlockerY = null;
      
      requestAnimationFrame(updateGraph);
    };

    let currentSimTime = timeData.length > 0 ? timeData[timeData.length - 1] + (1 / TRUE_SAMPLE_RATE) : performance.now() / 1000;

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        const chunk = new Uint16Array(event.data);
        const now = performance.now();
        
        for (let i = 0; i < chunk.length; i++) {
          let adcVal = chunk[i];
          latestAdcVal = adcVal;

          const voltage = (adcVal / ADC_MAX) * V_REF;
          let rawG = (voltage - 1.65) / sensitivity;
          let gForce = rawG - gOffset;

          // Stage 0: Auto-Zero DC Blocker (High-Pass Filter, ~1.2 Hz cutoff at 40 kHz)
          // Automatically returns transient step jumps, clamping shock, and DC drift back to 0.00g in ~0.2s
          if (isDcBlockerEnabled) {
            if (dcBlockerX === null) {
              dcBlockerX = gForce;
              dcBlockerY = 0;
              gForce = 0;
            } else {
              // 1st-order IIR DC-Blocker: y[n] = x[n] - x[n-1] + R * y[n-1]
              // R = 0.99981 gives ~1.2 Hz cutoff, preserving >99.99% of vibration frequencies >= 5 Hz
              const y = gForce - dcBlockerX + 0.99981 * dcBlockerY;
              dcBlockerX = gForce;
              dcBlockerY = y;
              gForce = y;
            }
          }
          
          if (isFilterEnabled) {
            // Stage 1: 3-point median filter (eliminates isolated impulse glitches without latching)
            if (p1 === null) {
              p1 = gForce;
              p2 = gForce;
            } else {
              const a = p2, b = p1, c = gForce;
              p2 = p1;
              p1 = gForce;
              if ((a - b) * (b - c) >= 0) gForce = b;
              else if ((b - a) * (a - c) >= 0) gForce = a;
              else gForce = c;
            }

            // Stage 2: 2 kHz Low-Pass Filter (eliminates high-frequency ADC quantization jitter, preserves >99.5% of vibration)
            if (lpfPrev === null) {
              lpfPrev = gForce;
            } else {
              gForce = lpfPrev + 0.24 * (gForce - lpfPrev);
              lpfPrev = gForce;
            }
          }
          
          timeData.push(currentSimTime);
          valData.push(gForce);
          allSamples.push({ t: currentSimTime, v: gForce });
          if (allSamples.length > 200000) {
            allSamples.shift(); // keep last 5 seconds to prevent unbounded memory growth
          }

          if (speedLogIsRecording) {
            const tRel = currentSimTime - speedLogStartSimTime;
            speedLogBuffer.push(tRel, gForce);
            if (gForce > speedLogMaxG) speedLogMaxG = gForce;
            if (gForce < speedLogMinG) speedLogMinG = gForce;
            speedLogSumSq += gForce * gForce;
          }
          
          currentSimTime += (1 / TRUE_SAMPLE_RATE);
        }
        
        samplesThisSecond += chunk.length;
        totalSamplesCount += chunk.length;

        // Check if active speed logging interval completed
        if (speedLogIsRecording && speedLogIntervalSec > 0) {
          const elapsed = (performance.now() - speedLogStartTime) / 1000;
          if (elapsed >= speedLogIntervalSec) {
            stopSpeedLogging();
          }
        }

        // Keep rolling window (40000 samples = 1 second)
        if (timeData.length > maxSamples) {
          const excess = timeData.length - maxSamples;
          timeData.splice(0, excess);
          valData.splice(0, excess);
        }
        
        // --- High-Speed FFT Processing (Every 200ms) ---
        if (now - lastFftTime >= 200 && valData.length >= FFT_SIZE) {
          lastFftTime = now;
          const fftResult = fft.process(valData, TRUE_SAMPLE_RATE);
          currentPeakFftMag = fftResult.peakMagnitude;
          currentPeakFreq = fftResult.peakFreq;

          signalFreqValueEl.textContent = fftResult.peakFreq > 0 ? fftResult.peakFreq.toFixed(1) : "0.0";
          if (peakMagValueEl) {
            peakMagValueEl.textContent = fftResult.peakMagnitude.toFixed(2);
          }

          // Update Auto-detect live RPM text
          if (detectedRpmText) {
            const liveRpm = Math.round(fftResult.peakFreq * 60);
            detectedRpmText.textContent = liveRpm > 0 ? `${liveRpm} RPM` : '-- RPM';
          }

          // Update FFT Spectrum Chart
          fftUplot.setData([fft.frequencies, fftResult.magnitudes]);
        }

        // --- Overall Stats Update (Every 500ms) ---
        if (now - lastTime >= 500) {
          const currentSampleRate = samplesThisSecond / ((now - lastTime) / 1000);
          
          let windowMax = valData[0] || 0;
          let windowMin = valData[0] || 0;
          for (let i = 1; i < valData.length; i++) {
            if (valData[i] > windowMax) windowMax = valData[i];
            if (valData[i] < windowMin) windowMin = valData[i];
          }
          
          freqValueEl.textContent = currentSampleRate.toFixed(0);
          maxValueEl.textContent = windowMax.toFixed(2);
          minValueEl.textContent = windowMin.toFixed(2);

          if (biasVoltageValueEl && rawAdcValueEl) {
            const v = (latestAdcVal / ADC_MAX) * V_REF;
            biasVoltageValueEl.textContent = v.toFixed(2);
            rawAdcValueEl.textContent = latestAdcVal;
            if (latestAdcVal >= 4090 || latestAdcVal <= 5) {
              biasVoltageValueEl.style.color = '#ef4444'; // Red alert for rail saturation
            } else {
              biasVoltageValueEl.style.color = 'var(--accent-color)';
            }
          }
          
          samplesThisSecond = 0;
          lastTime = now;
        }
      }
    };

    ws.onerror = (error) => {
      console.error('WebSocket Error:', error);
      if (isHttps && isWsInsecure) {
        showInsecureContentModal();
      } else {
        showToast('WebSocket connection failed. Ensure ESP32 is powered and connected.', 'warning');
      }
      disconnect();
    };

    ws.onclose = () => {
      disconnect();
    };

  } catch (err) {
    console.error('Error establishing WebSocket:', err);
    if (isHttps && isWsInsecure) {
      showInsecureContentModal();
    } else {
      showToast('Error establishing WebSocket: ' + err.message, 'warning');
    }
  }
}

function disconnect() {
  isConnected = false;
  connectBtn.textContent = 'Connect';
  connectBtn.classList.replace('secondary', 'primary');
  document.getElementById('connStatus').classList.remove('connected');
  document.getElementById('connLabel').textContent = 'DISCONNECTED';
  
  if (ws) {
    ws.close();
    ws = null;
  }
  p1 = null;
  p2 = null;
  lpfPrev = null;
  dcBlockerX = null;
  dcBlockerY = null;
}

let lastGraphUpdate = 0;
function updateGraph(timestamp) {
  if (!isConnected) return;
  
  // Cap waveform animation to 60 FPS
  if (timestamp - lastGraphUpdate > 1000 / 60) {
    uplot.setData([timeData, valData]);
    lastGraphUpdate = timestamp;
  }
  
  requestAnimationFrame(updateGraph);
}

// Export CSV (Full Rolling Buffer Dump)
function exportCSV() {
  if (allSamples.length === 0) {
    showToast("No data to export. Please connect to sensor first.", "warning");
    return;
  }
  
  const header = "Timestamp(ms),G-Force(g)\n";
  const chunks = [header];
  let chunkStr = "";
  for (let i = 0; i < allSamples.length; i++) {
    const row = allSamples[i];
    chunkStr += `${(row.t * 1000).toFixed(3)},${row.v.toFixed(4)}\n`;
    if (i % 20000 === 0 && chunkStr.length > 0) {
      chunks.push(chunkStr);
      chunkStr = "";
    }
  }
  if (chunkStr.length > 0) chunks.push(chunkStr);

  const blob = new Blob(chunks, { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", `esp32_wifi_data_${Date.now()}.csv`);
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, 1000);
  showToast(`Full buffer exported (${allSamples.length.toLocaleString()} samples)`, 'success');
}

// ============================================================
// Speed Run Data Logger Engine (Start/Stop Interval Recording)
// ============================================================
function formatStopwatch(seconds) {
  const m = Math.floor(seconds / 60).toString().padStart(2, '0');
  const s = Math.floor(seconds % 60).toString().padStart(2, '0');
  const ms = Math.floor((seconds % 1) * 10);
  return `${m}:${s}.${ms}`;
}

function updateSpeedLogUi() {
  if (!speedLogIsRecording) return;
  const elapsedSec = (performance.now() - speedLogStartTime) / 1000;
  if (speedLogTimer) speedLogTimer.textContent = formatStopwatch(elapsedSec);
  const sampleCount = Math.floor(speedLogBuffer.length / 2);
  if (speedLogSampleCount) speedLogSampleCount.textContent = sampleCount.toLocaleString() + ' pts';
  
  const peak = Math.max(
    Math.abs(speedLogMaxG === -Infinity ? 0 : speedLogMaxG), 
    Math.abs(speedLogMinG === Infinity ? 0 : speedLogMinG)
  );
  if (speedLogPeakG) speedLogPeakG.textContent = peak.toFixed(2) + ' g';

  if (speedLogIntervalSec > 0 && speedLogProgressFill) {
    const pct = Math.min(100, (elapsedSec / speedLogIntervalSec) * 100);
    speedLogProgressFill.style.width = `${pct}%`;
  }
}

function startSpeedLogging() {
  if (!isConnected) {
    showToast('Cannot start logging: Please connect to the ESP32 sensor first.', 'warning');
    return;
  }
  
  speedLogTargetRpm = targetRpmInput ? (parseInt(targetRpmInput.value, 10) || 1200) : 1200;
  const intervalVal = speedLogIntervalSelect ? speedLogIntervalSelect.value : '5';
  speedLogIntervalSec = intervalVal === 'manual' ? -1 : parseFloat(intervalVal);

  speedLogBuffer = [];
  speedLogStartTime = performance.now();
  speedLogStartSimTime = currentSimTime;
  speedLogMaxG = -Infinity;
  speedLogMinG = Infinity;
  speedLogSumSq = 0;
  speedLogIsRecording = true;

  // Visual cues
  if (speedLoggerBar) speedLoggerBar.classList.add('recording');
  if (speedLogRecordBtn) {
    speedLogRecordBtn.classList.add('recording');
    if (speedLogRecordBtnText) speedLogRecordBtnText.textContent = 'Stop & Save';
  }
  if (speedLogStatusBadge) {
    speedLogStatusBadge.className = 'speed-log-badge recording';
    speedLogStatusBadge.textContent = `REC ${speedLogTargetRpm} RPM`;
  }
  if (speedLogProgressFill) speedLogProgressFill.style.width = '0%';

  clearInterval(speedLogUiInterval);
  speedLogUiInterval = setInterval(updateSpeedLogUi, 100);

  const durationMsg = speedLogIntervalSec > 0 ? `${speedLogIntervalSec}s interval` : 'continuous manual mode';
  showToast(`Recording started for ${speedLogTargetRpm} RPM (${durationMsg})`, 'info');
}

function stopSpeedLogging() {
  if (!speedLogIsRecording) return;
  speedLogIsRecording = false;
  clearInterval(speedLogUiInterval);

  const elapsedSec = (performance.now() - speedLogStartTime) / 1000;
  const sampleCount = Math.floor(speedLogBuffer.length / 2);

  if (speedLoggerBar) speedLoggerBar.classList.remove('recording');
  if (speedLogRecordBtn) {
    speedLogRecordBtn.classList.remove('recording');
    if (speedLogRecordBtnText) speedLogRecordBtnText.textContent = 'Start Log';
  }
  if (speedLogProgressFill) speedLogProgressFill.style.width = '100%';

  if (sampleCount === 0) {
    if (speedLogStatusBadge) {
      speedLogStatusBadge.className = 'speed-log-badge ready';
      speedLogStatusBadge.textContent = 'READY';
    }
    showToast('Recording ended: No samples collected.', 'warning');
    return;
  }

  const rmsG = Math.sqrt(speedLogSumSq / sampleCount);
  const peakPositive = speedLogMaxG === -Infinity ? 0 : speedLogMaxG;
  const peakNegative = speedLogMinG === Infinity ? 0 : speedLogMinG;
  const peakToPeak = peakPositive - peakNegative;
  const dominantFreq = signalFreqValueEl ? signalFreqValueEl.textContent : '0.0';

  if (speedLogStatusBadge) {
    speedLogStatusBadge.className = 'speed-log-badge saved';
    speedLogStatusBadge.textContent = `SAVED (${speedLogTargetRpm} RPM)`;
  }

  // Package run data for prompt and generation
  lastCompletedRun = {
    targetRpm: speedLogTargetRpm,
    dominantFreq: dominantFreq,
    sampleRate: TRUE_SAMPLE_RATE,
    durationSec: elapsedSec,
    sampleCount: sampleCount,
    buffer: speedLogBuffer.slice(), // shallow copy of flattened data points
    maxG: peakPositive,
    minG: peakNegative,
    rmsG: rmsG,
    sensitivity: sensitivity,
    isFilterEnabled: isFilterEnabled,
    isDcBlockerEnabled: isDcBlockerEnabled,
    timestamp: new Date().toISOString()
  };

  // Populate prompt summary and show modal
  if (promptRpmVal) promptRpmVal.textContent = `${speedLogTargetRpm} RPM`;
  if (promptFreqVal) promptFreqVal.textContent = `${dominantFreq} Hz (1X Spindle Peak)`;
  if (promptDurationVal) promptDurationVal.textContent = `${elapsedSec.toFixed(3)} seconds`;
  if (promptSamplesVal) promptSamplesVal.textContent = `${sampleCount.toLocaleString()} samples @ 40 kHz`;

  if (pdfPromptModal) {
    pdfPromptModal.classList.add('open');
    pdfPromptModal.setAttribute('aria-hidden', 'false');
  }
}

// Builds and downloads the engineered CSV file for a completed run
function exportSpeedRunCsv(run) {
  if (!run || !run.buffer || run.buffer.length === 0) return;
  const { targetRpm, dominantFreq, sampleRate, durationSec, sampleCount, buffer, maxG, minG, rmsG, sensitivity, isFilterEnabled, isDcBlockerEnabled, timestamp } = run;
  const stamp = timestamp.replace(/[:.]/g, '-').slice(0, 19);

  const headerLines = [
    `# ============================================================`,
    `# SENSORY PRO MONITOR — SPINDLE ROTATION SPEED RUN DATA LOG`,
    `# ============================================================`,
    `# Target Spindle Speed    : ${targetRpm} RPM`,
    `# Dominant FFT Frequency   : ${dominantFreq} Hz`,
    `# True Sampling Rate       : ${sampleRate} Hz (Samples/Sec)`,
    `# Run Duration             : ${durationSec.toFixed(3)} seconds`,
    `# Total Data Points        : ${sampleCount}`,
    `# Peak Positive            : +${maxG.toFixed(4)} g`,
    `# Peak Negative            : ${minG.toFixed(4)} g`,
    `# Peak-to-Peak             : ${(maxG - minG).toFixed(4)} g`,
    `# RMS Acceleration         : ${rmsG.toFixed(4)} g`,
    `# Calibrated Sensitivity   : ${(sensitivity * 1000).toFixed(2)} mV/g`,
    `# DC Blocker Filter        : ${isDcBlockerEnabled ? 'ENABLED (1.2 Hz Cutoff)' : 'DISABLED'}`,
    `# DSP Filter               : ${isFilterEnabled ? 'ENABLED (Median + 2 kHz LPF)' : 'DISABLED'}`,
    `# Sensor Model             : TE Connectivity 830M1-0100 (Piezoelectric MEMS)`,
    `# Recorded At (ISO)        : ${timestamp}`,
    `# ============================================================`,
    `Time_s,Time_ms,Acceleration_g\n`
  ].join('\n');

  const chunks = [headerLines];
  let rowChunk = '';
  for (let i = 0; i < buffer.length; i += 2) {
    const t = buffer[i];
    const g = buffer[i + 1];
    rowChunk += `${t.toFixed(6)},${(t * 1000).toFixed(3)},${g.toFixed(4)}\n`;
    if (i % 20000 === 0 && rowChunk.length > 0) {
      chunks.push(rowChunk);
      rowChunk = '';
    }
  }
  if (rowChunk.length > 0) chunks.push(rowChunk);

  const blob = new Blob(chunks, { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const filename = `Sensory_Vibration_${targetRpm}RPM_${durationSec.toFixed(1)}s_${stamp}.csv`;
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1000);

  const sizeMB = (blob.size / (1024 * 1024)).toFixed(2);
  showToast(`CSV Saved: ${filename} (${sampleCount.toLocaleString()} pts, ${sizeMB} MB)`, 'success');
}

function closePdfPromptModal() {
  if (pdfPromptModal) {
    pdfPromptModal.classList.remove('open');
    pdfPromptModal.setAttribute('aria-hidden', 'true');
  }
}

// PDF Prompt User Action Handlers
promptCsvOnlyBtn?.addEventListener('click', () => {
  closePdfPromptModal();
  if (lastCompletedRun) {
    exportSpeedRunCsv(lastCompletedRun);
  }
});

promptPdfAndCsvBtn?.addEventListener('click', async () => {
  closePdfPromptModal();
  if (lastCompletedRun) {
    // 1. Export CSV
    exportSpeedRunCsv(lastCompletedRun);
    // 2. Generate and download PDF Report with 0-20 kHz log spectrum
    try {
      showToast('Generating Engineering PDF Report (0-20 kHz)...', 'info');
      const pdfFilename = await generatePdfReport(lastCompletedRun);
      showToast(`PDF Report Saved: ${pdfFilename}`, 'success');
    } catch (err) {
      console.error('Failed to generate PDF report:', err);
      showToast('Error generating PDF: ' + err.message, 'warning');
    }
  }
});

closePdfPromptBtn?.addEventListener('click', () => {
  closePdfPromptModal();
  if (lastCompletedRun) {
    exportSpeedRunCsv(lastCompletedRun); // safe fallback so data is never lost
  }
});

pdfPromptModal?.addEventListener('click', (e) => {
  if (e.target === pdfPromptModal) {
    closePdfPromptModal();
    if (lastCompletedRun) {
      exportSpeedRunCsv(lastCompletedRun);
    }
  }
});

// --- Insecure Content (Mixed Content) Modal Logic ---
function showInsecureContentModal() {
  if (insecureContentModal) {
    if (chromeSettingsUrlInput) {
      const origin = encodeURIComponent(window.location.origin);
      chromeSettingsUrlInput.value = `chrome://settings/content/siteDetails?site=${origin}`;
    }
    insecureContentModal.classList.add('open');
    insecureContentModal.setAttribute('aria-hidden', 'false');
  }
}

function closeInsecureContentModal() {
  if (insecureContentModal) {
    insecureContentModal.classList.remove('open');
    insecureContentModal.setAttribute('aria-hidden', 'true');
  }
}

closeInsecureModalBtn?.addEventListener('click', closeInsecureContentModal);

insecureContentModal?.addEventListener('click', (e) => {
  if (e.target === insecureContentModal) {
    closeInsecureContentModal();
  }
});

insecureHelpBtn?.addEventListener('click', () => {
  showInsecureContentModal();
});

insecureReloadBtn?.addEventListener('click', () => {
  sessionStorage.setItem('sensory_auto_connect', 'true');
  window.location.reload();
});

insecureRetryBtn?.addEventListener('click', () => {
  closeInsecureContentModal();
  showToast('Retrying WebSocket connection to ESP32...', 'info');
  connect();
});

copySettingsUrlBtn?.addEventListener('click', async () => {
  if (chromeSettingsUrlInput) {
    try {
      await navigator.clipboard.writeText(chromeSettingsUrlInput.value);
      showToast('Settings URL copied! Paste into address bar in a new tab.', 'success');
    } catch {
      chromeSettingsUrlInput.select();
      document.execCommand('copy');
      showToast('Settings URL copied to clipboard!', 'success');
    }
  }
});

// Show Insecure Content button whenever running on HTTPS
if (window.location.protocol === 'https:') {
  if (insecureHelpBtn) insecureHelpBtn.style.display = 'inline-flex';
}

// Auto-connect after page reload if user clicked 'Reload Page & Connect'
if (sessionStorage.getItem('sensory_auto_connect') === 'true') {
  sessionStorage.removeItem('sensory_auto_connect');
  setTimeout(() => {
    connect();
  }, 600);
}

// Register PWA Service Worker for 100% Offline Support (Works without internet on ESP32 AP)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const base = import.meta.env.BASE_URL || '/';
    const swPath = `${base.replace(/\/$/, '')}/sw.js`;

    navigator.serviceWorker.register(swPath)
      .then((registration) => {
        console.log('[PWA] Service Worker active with scope:', registration.scope);

        registration.onupdatefound = () => {
          const installingWorker = registration.installing;
          if (installingWorker) {
            installingWorker.onstatechange = () => {
              if (installingWorker.state === 'installed') {
                if (!navigator.serviceWorker.controller) {
                  showToast('Offline Mode Ready: Dashboard will work without internet when on ESP32 Wi-Fi.', 'success');
                }
              }
            };
          }
        };
      })
      .catch((err) => {
        console.warn('[PWA] Service Worker registration failed:', err);
      });
  });
}

// --- PWA Desktop/Mobile Installation Prompt Handling ---
let deferredInstallPrompt = null;
const pwaInstallBtn = document.getElementById('pwaInstallBtn');

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (pwaInstallBtn && !window.matchMedia('(display-mode: standalone)').matches) {
    pwaInstallBtn.style.display = 'inline-flex';
  }
});

pwaInstallBtn?.addEventListener('click', async () => {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    console.log('[PWA] User response to installation prompt:', outcome);
    deferredInstallPrompt = null;
    pwaInstallBtn.style.display = 'none';
  }
});

window.addEventListener('appinstalled', () => {
  console.log('[PWA] Application successfully installed to home screen / desktop.');
  if (pwaInstallBtn) pwaInstallBtn.style.display = 'none';
  showToast('Sensory Monitor installed as desktop app!', 'success');
});

// Speed Logger Event Listeners
speedLogRecordBtn?.addEventListener('click', () => {
  if (speedLogIsRecording) {
    stopSpeedLogging();
  } else {
    startSpeedLogging();
  }
});

autoDetectRpmBtn?.addEventListener('click', () => {
  if (currentPeakFreq > 0.5) {
    const rpm = Math.round(currentPeakFreq * 60);
    if (targetRpmInput) {
      targetRpmInput.value = rpm;
      targetRpmInput.style.borderColor = '#10B981';
      setTimeout(() => targetRpmInput.style.borderColor = '', 1200);
    }
    showToast(`Detected spindle speed: ${rpm} RPM (${currentPeakFreq.toFixed(1)} Hz)`, 'info');
  } else {
    showToast('Spindle is currently idle or peak < 0.5 Hz. Please start the spindle first.', 'warning');
  }
});

// Event Listeners
connectBtn.addEventListener('click', () => {
  if (isConnected) {
    disconnect();
  } else {
    connect();
  }
});

exportBtn.addEventListener('click', exportCSV);

tareBtn.addEventListener('click', (e) => {
  if (e.shiftKey) {
    gOffset = 0;
    p1 = null;
    p2 = null;
    lpfPrev = null;
    alert("Tare reset to 0. Raw offset restored.");
    return;
  }

  if (valData.length === 0) {
    alert("No data available to tare.");
    return;
  }
  
  let sum = 0;
  for (let i = 0; i < valData.length; i++) {
    sum += valData[i];
  }
  
  const avgG = sum / valData.length;
  gOffset += avgG;
  
  // Instantly re-center all currently displayed buffer points so the graph zeroes without lag
  for (let i = 0; i < valData.length; i++) {
    valData[i] -= avgG;
  }
  
  // Clear filter memories so old pre-tare levels don't bleed into post-tare samples
  p1 = null;
  p2 = null;
  lpfPrev = null;
  dcBlockerX = null;
  dcBlockerY = null;
  
  uplot.setData([timeData, valData]);
  console.log("Tared to 0g. Applied offset:", gOffset);
});

filterBtn.addEventListener('click', () => {
  isFilterEnabled = !isFilterEnabled;
  filterBtn.textContent = isFilterEnabled ? "Filter: ON" : "Filter: OFF";
  if (isFilterEnabled) {
    filterBtn.classList.remove('filter-off');
  } else {
    filterBtn.classList.add('filter-off');
  }
  const modalToggle = document.getElementById('modalFilterToggle');
  if (modalToggle) modalToggle.checked = isFilterEnabled;
  const badge = document.getElementById('modalFilterBadge');
  if (badge) {
    badge.textContent = isFilterEnabled ? 'ACTIVE' : 'DISABLED';
    badge.className = `setting-badge ${isFilterEnabled ? '' : 'off'}`;
  }
  p1 = null;
  p2 = null;
  lpfPrev = null;
  dcBlockerX = null;
  dcBlockerY = null;
});

calBtn.addEventListener('click', (e) => {
  // If user holds Shift while clicking, reset back to factory calibrated 13.79 mV/g
  if (e.shiftKey) {
    sensitivity = DEFAULT_SENSITIVITY;
    localStorage.setItem('cal_sensitivity', sensitivity.toFixed(5));
    updateSidebarSensitivity();
    alert(`Reset to Default: ${(DEFAULT_SENSITIVITY * 1000).toFixed(2)} mV/g`);
    return;
  }

  if (currentPeakFftMag < 0.3) {
    alert("Please turn ON the 1.0g shaker first before calibrating.");
    return;
  }
  
  // Guard against transient shock spikes in the rolling window
  let windowMax = 0;
  for (let i = 0; i < valData.length; i++) {
    const absVal = Math.abs(valData[i]);
    if (absVal > windowMax) windowMax = absVal;
  }
  if (windowMax > 4.0) {
    alert(`Calibration Blocked: A large impact or spike (${windowMax.toFixed(1)}g) was detected in the window.\nKeep the 1g shaker steady and wait for the wave to become uniform before calibrating.`);
    return;
  }

  const oldSens = sensitivity;
  let proposedSens = sensitivity * currentPeakFftMag;

  // Strict physical sanity check: 830M1-0100 sensitivity cannot physically be outside 11.0 to 16.5 mV/g
  if (proposedSens < 0.011 || proposedSens > 0.0165) {
    alert(`Calibration Error: Calculated sensitivity (${(proposedSens * 1000).toFixed(2)} mV/g) is outside physical sensor specifications (11.0 to 16.5 mV/g).\nResetting to true calibrated baseline: ${(DEFAULT_SENSITIVITY * 1000).toFixed(2)} mV/g.`);
    sensitivity = DEFAULT_SENSITIVITY;
  } else {
    sensitivity = proposedSens;
    alert(`Calibrated Successfully!\nSensitivity: ${(oldSens * 1000).toFixed(2)} mV/g -> ${(sensitivity * 1000).toFixed(2)} mV/g\nSignal locked to 1.00 g!`);
  }

  localStorage.setItem('cal_sensitivity', sensitivity.toFixed(5));
  updateSidebarSensitivity();
});

// Toast Notification System
function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast--${type}`;
  toast.innerHTML = `
    <span>${message}</span>
    <button class="toast-dismiss">&times;</button>
  `;

  toast.querySelector('.toast-dismiss').addEventListener('click', () => {
    toast.remove();
  });

  container.appendChild(toast);
  setTimeout(() => {
    toast.style.animation = 'toast-out 0.25s ease forwards';
    setTimeout(() => toast.remove(), 250);
  }, 3500);
}

// Update sidebar live sensitivity display
function updateSidebarSensitivity() {
  const el = document.getElementById('sidebarSensValue');
  if (el) {
    el.textContent = `${(sensitivity * 1000).toFixed(2)} mV/g`;
  }
}
updateSidebarSensitivity();

// --- Settings Modal & Controls ---
const settingsModal = document.getElementById('settingsModal');
const closeSettingsBtn = document.getElementById('closeSettingsBtn');
const dcBlockerToggle = document.getElementById('dcBlockerToggle');
const dcBlockerBadge = document.getElementById('dcBlockerBadge');
const modalFilterToggle = document.getElementById('modalFilterToggle');
const modalFilterBadge = document.getElementById('modalFilterBadge');
const modalSensValue = document.getElementById('modalSensValue');
const resetSensBtn = document.getElementById('resetSensBtn');

function updateSettingsUI() {
  if (dcBlockerToggle) dcBlockerToggle.checked = isDcBlockerEnabled;
  if (dcBlockerBadge) {
    dcBlockerBadge.textContent = isDcBlockerEnabled ? 'ACTIVE' : 'DISABLED';
    dcBlockerBadge.className = `setting-badge ${isDcBlockerEnabled ? '' : 'off'}`;
  }
  if (modalFilterToggle) modalFilterToggle.checked = isFilterEnabled;
  if (modalFilterBadge) {
    modalFilterBadge.textContent = isFilterEnabled ? 'ACTIVE' : 'DISABLED';
    modalFilterBadge.className = `setting-badge ${isFilterEnabled ? '' : 'off'}`;
  }
  if (modalSensValue) {
    modalSensValue.textContent = `${(sensitivity * 1000).toFixed(2)} mV/g`;
  }
}
updateSettingsUI();

function openSettingsModal() {
  updateSettingsUI();
  settingsModal?.classList.add('open');
  settingsModal?.setAttribute('aria-hidden', 'false');
}

function closeSettingsModal() {
  settingsModal?.classList.remove('open');
  settingsModal?.setAttribute('aria-hidden', 'true');
  // Re-highlight the dashboard button on sidebar
  document.querySelectorAll('.sidebar-nav .nav-item').forEach(b => {
    if (b.getAttribute('data-page') === 'dashboard') b.classList.add('active');
    else b.classList.remove('active');
  });
}

closeSettingsBtn?.addEventListener('click', closeSettingsModal);
settingsModal?.addEventListener('click', (e) => {
  if (e.target === settingsModal) closeSettingsModal();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && settingsModal?.classList.contains('open')) {
    closeSettingsModal();
  }
});

// Auto-Zero DC Blocker Toggle in Settings
dcBlockerToggle?.addEventListener('change', () => {
  isDcBlockerEnabled = dcBlockerToggle.checked;
  localStorage.setItem('dc_blocker_enabled', isDcBlockerEnabled ? 'true' : 'false');
  dcBlockerX = null;
  dcBlockerY = null;
  updateSettingsUI();
  showToast(
    isDcBlockerEnabled 
      ? 'Auto-Zero DC Blocker Enabled (Auto-centers baseline in ~0.2s)' 
      : 'Auto-Zero DC Blocker Disabled (Raw DC offset enabled)',
    isDcBlockerEnabled ? 'success' : 'warning'
  );
});

// Dual-Stage Filter Toggle in Settings
modalFilterToggle?.addEventListener('change', () => {
  isFilterEnabled = modalFilterToggle.checked;
  filterBtn.textContent = isFilterEnabled ? "Filter: ON" : "Filter: OFF";
  if (isFilterEnabled) {
    filterBtn.classList.remove('filter-off');
  } else {
    filterBtn.classList.add('filter-off');
  }
  p1 = null;
  p2 = null;
  lpfPrev = null;
  dcBlockerX = null;
  dcBlockerY = null;
  updateSettingsUI();
  showToast(
    isFilterEnabled ? 'Dual-Stage Filter ON' : 'Dual-Stage Filter OFF (Raw ADC stream)',
    isFilterEnabled ? 'success' : 'warning'
  );
});

// Reset Sensitivity Button in Settings
resetSensBtn?.addEventListener('click', () => {
  sensitivity = DEFAULT_SENSITIVITY;
  localStorage.setItem('cal_sensitivity', sensitivity.toFixed(5));
  updateSidebarSensitivity();
  updateSettingsUI();
  showToast(`Sensitivity reset to baseline: ${(DEFAULT_SENSITIVITY * 1000).toFixed(2)} mV/g`, 'success');
});

// Sidebar Navigation Interactivity
document.querySelectorAll('.sidebar-nav .nav-item').forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    document.querySelectorAll('.sidebar-nav .nav-item').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');

    const page = btn.getAttribute('data-page');
    if (page === 'dashboard') {
      showToast('Viewing Live Dashboard', 'success');
      document.querySelector('.content-area')?.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (page === 'trends') {
      showToast('Trend Analytics module ready for batch log imports', 'info');
    } else if (page === 'alarms') {
      showToast('ISO 10816 Vibration Alarm thresholds: Normal (<1.8g)', 'info');
    } else if (page === 'settings') {
      openSettingsModal();
    }
  });
});

// ============================================================
// Layout Switcher (Side-by-Side vs Stacked Mode)
// ============================================================
const layoutBtn = document.getElementById('layoutBtn');
const layoutBtnText = document.getElementById('layoutBtnText');
const layoutIcon = document.getElementById('layoutIcon');
const sidebarToggleBtn = document.getElementById('sidebarToggleBtn');
const sidebarEl = document.querySelector('.sidebar');

const SIDE_BY_SIDE_SVG = `<rect x="3" y="3" width="8" height="18" rx="2"/><rect x="13" y="3" width="8" height="18" rx="2"/>`;
const STACKED_SVG = `<rect x="3" y="3" width="18" height="8" rx="2"/><rect x="3" y="13" width="18" height="8" rx="2"/>`;

function applyLayout(isSideBySide) {
  if (isSideBySide) {
    document.body.classList.add('layout-side-by-side');
    if (layoutBtnText) layoutBtnText.textContent = 'Stacked View';
    if (layoutIcon) layoutIcon.innerHTML = STACKED_SVG;
    localStorage.setItem('dashboard_layout', 'side-by-side');
  } else {
    document.body.classList.remove('layout-side-by-side');
    if (layoutBtnText) layoutBtnText.textContent = 'Split View';
    if (layoutIcon) layoutIcon.innerHTML = SIDE_BY_SIDE_SVG;
    localStorage.setItem('dashboard_layout', 'stacked');
  }

  // Smooth multiple reflow ticks so uPlot adapts to CSS animation transitions
  requestAnimationFrame(resizeCharts);
  setTimeout(resizeCharts, 80);
  setTimeout(resizeCharts, 260);
}

// Initial layout load from preferences
const savedLayout = localStorage.getItem('dashboard_layout');
if (savedLayout === 'side-by-side') {
  applyLayout(true);
}

layoutBtn?.addEventListener('click', () => {
  const isCurrentlySideBySide = document.body.classList.contains('layout-side-by-side');
  applyLayout(!isCurrentlySideBySide);
  showToast(
    !isCurrentlySideBySide 
      ? 'Split View Active: Sidebar minimized & both charts side-by-side in one frame' 
      : 'Stacked View Active: Standard top-and-bottom layout',
    'info'
  );
});

// Manual Sidebar Collapse / Expand Toggle
function toggleSidebar() {
  const isSideBySide = document.body.classList.contains('layout-side-by-side');
  const toggleText = sidebarToggleBtn?.querySelector('.toggle-text');
  if (isSideBySide) {
    // In side-by-side mode, toggle the .sidebar--expanded override
    const isExpanded = sidebarEl?.classList.toggle('sidebar--expanded');
    if (sidebarToggleBtn) {
      sidebarToggleBtn.title = isExpanded ? 'Collapse Sidebar' : 'Expand Sidebar';
      if (toggleText) toggleText.textContent = isExpanded ? 'Collapse' : 'Expand';
    }
  } else {
    // In normal stacked mode, toggle .collapsed
    const isNowCollapsed = sidebarEl?.classList.toggle('collapsed');
    if (sidebarToggleBtn) {
      sidebarToggleBtn.title = isNowCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar';
      if (toggleText) toggleText.textContent = isNowCollapsed ? 'Expand' : 'Collapse';
    }
  }
  requestAnimationFrame(resizeCharts);
  setTimeout(resizeCharts, 80);
  setTimeout(resizeCharts, 260);
}

sidebarToggleBtn?.addEventListener('click', toggleSidebar);

// Clicking the logo header or icon in collapsed rail also expands the sidebar
document.querySelector('.sidebar-logo')?.addEventListener('click', (e) => {
  if (e.target.closest('#sidebarToggleBtn')) return; // handled by button's click listener
  const isCollapsed = sidebarEl?.classList.contains('collapsed') || 
    (document.body.classList.contains('layout-side-by-side') && !sidebarEl?.classList.contains('sidebar--expanded'));
  if (isCollapsed) {
    toggleSidebar();
  }
});

// ============================================================
// Screen Recorder (Full HD / 60 FPS WebM Video Recording & Download)
// ============================================================
const recordBtn = document.getElementById('recordBtn');
const recordBtnText = document.getElementById('recordBtnText');
let mediaRecorder = null;
let recordedChunks = [];
let recordStream = null;
let recordTimerInterval = null;
let recordSeconds = 0;

function formatRecordTime(secs) {
  const m = Math.floor(secs / 60).toString().padStart(2, '0');
  const s = (secs % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

async function startScreenRecording() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    alert('Screen recording requires a modern browser supporting getDisplayMedia (Google Chrome, Microsoft Edge, Brave).');
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        displaySurface: 'browser',
        frameRate: 60
      },
      audio: false
    });

    recordStream = stream;
    recordedChunks = [];
    recordSeconds = 0;

    let mimeType = 'video/webm;codecs=vp9';
    if (!MediaRecorder.isTypeSupported(mimeType)) {
      mimeType = MediaRecorder.isTypeSupported('video/webm') ? 'video/webm' : '';
    }

    mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        recordedChunks.push(e.data);
      }
    };

    mediaRecorder.onstop = () => {
      clearInterval(recordTimerInterval);
      if (recordBtn) {
        recordBtn.classList.remove('recording');
        recordBtn.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="5" fill="#EF4444"/><circle cx="12" cy="12" r="9" stroke="currentColor"/></svg>
          <span id="recordBtnText">Record</span>
        `;
      }

      if (recordStream) {
        recordStream.getTracks().forEach(track => track.stop());
        recordStream = null;
      }

      if (recordedChunks.length === 0) return;

      const blob = new Blob(recordedChunks, { type: mimeType || 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      a.href = url;
      a.download = `Sensory_Screen_Record_${stamp}.webm`;
      document.body.appendChild(a);
      a.click();

      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 1000);

      const sizeMB = (blob.size / (1024 * 1024)).toFixed(2);
      showToast(`Video saved: Sensory_Screen_Record_${stamp}.webm (${sizeMB} MB)`, 'success');
    };

    // If user clicks the browser's native "Stop sharing" bar
    stream.getVideoTracks()[0].onended = () => {
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        mediaRecorder.stop();
      }
    };

    mediaRecorder.start(1000); // 1-second chunks
    if (recordBtn) {
      recordBtn.classList.add('recording');
      recordBtn.innerHTML = `<span class="rec-dot"></span> 00:00 Stop`;
    }

    recordTimerInterval = setInterval(() => {
      recordSeconds++;
      if (recordBtn) {
        recordBtn.innerHTML = `<span class="rec-dot"></span> ${formatRecordTime(recordSeconds)} Stop`;
      }
    }, 1000);

    showToast('Screen Recording Active (60 FPS). Click Stop when finished.', 'info');

  } catch (err) {
    console.error('Screen recording canceled or failed:', err);
    if (err.name !== 'NotAllowedError') {
      alert('Unable to capture screen: ' + err.message);
    }
  }
}

function stopScreenRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
}

recordBtn?.addEventListener('click', () => {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    stopScreenRecording();
  } else {
    startScreenRecording();
  }
});
