// In-place Radix-2 Cooley-Tukey FFT with Hann windowing and parabolic peak interpolation
export class FFT {
  constructor(size = 4096) {
    if ((size & (size - 1)) !== 0) {
      throw new Error("FFT size must be a power of 2");
    }
    this.size = size;
    this.halfSize = size / 2;
    this.log2N = Math.round(Math.log2(size));

    // Precompute bit-reversal lookup table
    this.bitRev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let x = i;
      let rev = 0;
      for (let b = 0; b < this.log2N; b++) {
        rev = (rev << 1) | (x & 1);
        x >>= 1;
      }
      this.bitRev[i] = rev;
    }

    // Precompute twiddle factors (Euler's formula: e^(-2*pi*i*k/N))
    this.cosTable = new Float32Array(this.halfSize);
    this.sinTable = new Float32Array(this.halfSize);
    for (let i = 0; i < this.halfSize; i++) {
      const angle = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }

    // Precompute Hann window to prevent spectral leakage
    this.hannWindow = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      this.hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
    }

    // Reusable buffers to avoid garbage collection pauses
    this.real = new Float32Array(size);
    this.imag = new Float32Array(size);
    this.magnitudes = new Float32Array(this.halfSize);
    this.frequencies = new Float32Array(this.halfSize);
  }

  initFrequencies(sampleRate) {
    const binWidth = sampleRate / this.size;
    for (let i = 0; i < this.halfSize; i++) {
      this.frequencies[i] = i * binWidth;
    }
  }

  process(inputData, sampleRate) {
    const N = this.size;
    if (inputData.length < N) {
      return {
        peakFreq: 0,
        peakMagnitude: 0,
        frequencies: this.frequencies,
        magnitudes: this.magnitudes
      };
    }

    const real = this.real;
    const imag = this.imag;

    // 1. Remove DC offset (mean subtraction) from the window
    let mean = 0;
    const startIdx = inputData.length - N;
    for (let i = 0; i < N; i++) {
      mean += inputData[startIdx + i];
    }
    mean /= N;

    // 2. Windowing + Bit-reversal permutation into real array
    for (let i = 0; i < N; i++) {
      const rev = this.bitRev[i];
      const val = (inputData[startIdx + i] - mean) * this.hannWindow[i];
      real[rev] = val;
      imag[rev] = 0;
    }

    // 3. Cooley-Tukey Radix-2 Decimation-in-Time
    for (let len = 2; len <= N; len <<= 1) {
      const halfLen = len >> 1;
      const step = N / len;
      for (let i = 0; i < N; i += len) {
        for (let k = 0; k < halfLen; k++) {
          const tableIdx = k * step;
          const cos = this.cosTable[tableIdx];
          const sin = this.sinTable[tableIdx];
          const r_idx = i + k + halfLen;
          const v_r = real[r_idx] * cos - imag[r_idx] * sin;
          const v_i = real[r_idx] * sin + imag[r_idx] * cos;
          const u_r = real[i + k];
          const u_i = imag[i + k];

          real[i + k] = u_r + v_r;
          imag[i + k] = u_i + v_i;
          real[r_idx] = u_r - v_r;
          imag[r_idx] = u_i - v_i;
        }
      }
    }

    // 4. Calculate single-sided magnitudes
    // Hann window scaling: 4 / N yields peak amplitude of original sine wave
    const scale = 4 / N;
    const half = this.halfSize;
    let maxMag = 0;
    let peakIndex = 0;

    // Ignore sub-5Hz drift (0.125s cycle)
    const minBin = Math.max(1, Math.floor(5 / (sampleRate / N)));

    for (let i = 0; i < half; i++) {
      const mag = Math.sqrt(real[i] * real[i] + imag[i] * imag[i]) * scale;
      this.magnitudes[i] = mag;
      if (i >= minBin && mag > maxMag) {
        maxMag = mag;
        peakIndex = i;
      }
    }

    // 5. Grandke Analytical Peak Interpolator for Hann-windowed spectrum
    let peakFreq = 0;
    let peakMag = maxMag;
    const NOISE_FLOOR = 0.05; // 0.05g noise threshold

    if (peakIndex > 0 && peakIndex < half - 1 && maxMag > NOISE_FLOOR) {
      const mCenter = this.magnitudes[peakIndex];
      const mLeft = this.magnitudes[peakIndex - 1];
      const mRight = this.magnitudes[peakIndex + 1];

      const isRight = mRight >= mLeft;
      const mNeighbor = isRight ? mRight : mLeft;

      let delta = 0;
      if (mCenter + mNeighbor > 1e-6) {
        delta = (2 * mNeighbor - mCenter) / (mCenter + mNeighbor);
        // Physical offset must lie between 0 and 0.5 bins
        delta = Math.max(0, Math.min(0.5, delta));
      }

      // Exact analytical frequency
      const binOffset = isRight ? delta : -delta;
      peakFreq = (peakIndex + binOffset) * (sampleRate / N);

      // Exact analytical amplitude (recovers scalloping loss)
      if (delta > 1e-4) {
        const shape = Math.sin(Math.PI * delta) / (Math.PI * delta * (1 - delta * delta));
        if (shape > 0.1) {
          peakMag = mCenter / shape;
        }
      }
    } else if (peakIndex > 0 && maxMag > NOISE_FLOOR) {
      peakFreq = peakIndex * (sampleRate / N);
    }

    return {
      peakFreq: Math.max(0, peakFreq),
      peakMagnitude: peakMag,
      frequencies: this.frequencies,
      magnitudes: this.magnitudes
    };
  }
}
