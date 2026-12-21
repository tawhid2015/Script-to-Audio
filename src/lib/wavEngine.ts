import { PEAK_BUCKETS_PER_SEC, SAMPLE_RATE } from "./constants";

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Decodes compressed audio bytes (e.g. MP3 from Built-In Bangla TTS) into normalized
 * mono Int16 PCM resampled to targetSampleRate (24kHz) so waveforms, VU meter, line sync,
 * and seamless WAV exports work identically across both modes.
 */
export async function decodeAudioBytesToPcm(
  bytes: Uint8Array,
  targetSampleRate = SAMPLE_RATE
): Promise<{ pcm: Int16Array; sampleRate: number }> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const copyBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const decoded = await ctx.decodeAudioData(copyBuf);

    // Resample cleanly to mono targetSampleRate via OfflineAudioContext
    const frameCount = Math.max(1, Math.ceil(decoded.duration * targetSampleRate));
    const offline = new OfflineAudioContext(1, frameCount, targetSampleRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    const floatData = rendered.getChannelData(0);

    const pcm = new Int16Array(floatData.length);
    for (let i = 0; i < floatData.length; i++) {
      const clamped = Math.max(-1, Math.min(1, floatData[i]));
      pcm[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
    return { pcm, sampleRate: targetSampleRate };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Applies gentle analog vocal warming & broadcast normalization so Built-In Bangla TTS
 * sounds softer, fuller, and less metallic/robotic.
 */
export function applyVocalWarmthDsp(
  pcm: Int16Array,
  sampleRate: number,
  warmthStrength = 0.55
): Int16Array {
  if (pcm.length === 0) return pcm;
  const out = new Int16Array(pcm.length);

  // Subtle 1-pole high-frequency smoothing (reduces metallic sibilance harshness)
  const alpha = Math.max(0.18, Math.min(0.65, 0.55 - warmthStrength * 0.25));
  let lp = 0;
  // Subtle DC blocker
  let prevIn = 0;
  let prevOut = 0;
  // Gentle low-mid body warmth resonance around chest register
  let body = 0;
  const bodyCoeff = Math.min(0.12, (2 * Math.PI * 240) / sampleRate);

  const floatTmp = new Float32Array(pcm.length);
  let peak = 0;

  for (let i = 0; i < pcm.length; i++) {
    const x = pcm[i] / 32768;
    // DC block
    const dcFree = x - prevIn + 0.995 * prevOut;
    prevIn = x;
    prevOut = dcFree;

    // Warm low-pass blend
    lp += alpha * (dcFree - lp);
    const softened = dcFree * (1 - warmthStrength * 0.52) + lp * (warmthStrength * 0.52);

    // Subtle chest warmth boost
    body += bodyCoeff * (softened - body);
    const shaped = softened + body * (warmthStrength * 0.22);

    // Gentle soft-knee saturation for natural analog fullness
    const sat = Math.tanh(shaped * 1.12) / Math.tanh(1.12);
    floatTmp[i] = sat;
    const absV = Math.abs(sat);
    if (absV > peak) peak = absV;
  }

  // Smooth broadcast peak normalization (~ -1.8 dBFS) so chunks stay consistent
  const targetPeak = 0.81;
  const gain = peak > 0.02 ? Math.min(2.4, targetPeak / peak) : 1;

  for (let i = 0; i < floatTmp.length; i++) {
    const v = Math.max(-1, Math.min(1, floatTmp[i] * gain));
    out[i] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
  }
  return out;
}

/**
 * Concatenates multiple conditioned Int16 PCM phrase arrays with soft silence pauses.
 */
export function concatPcmWithPause(
  segments: Int16Array[],
  sampleRate: number,
  pauseSec = 0.09
): Int16Array {
  if (segments.length === 0) return new Int16Array(0);
  if (segments.length === 1) return segments[0];

  const gapSamples = Math.max(0, Math.floor(sampleRate * pauseSec));
  let totalLen = 0;
  for (let i = 0; i < segments.length; i++) {
    totalLen += segments[i].length;
    if (i < segments.length - 1) totalLen += gapSamples;
  }

  const out = new Int16Array(totalLen);
  let cursor = 0;
  for (let i = 0; i < segments.length; i++) {
    out.set(segments[i], cursor);
    cursor += segments[i].length;
    if (i < segments.length - 1) cursor += gapSamples;
  }
  return out;
}

/**
 * Parses a RIFF/WAVE buffer (or treats input as raw L16 PCM if no RIFF header)
 * and extracts normalized mono Int16 PCM samples + sampleRate.
 */
export function extractPcmFromAudioBytes(
  bytes: Uint8Array,
  fallbackSampleRate = SAMPLE_RATE
): { pcm: Int16Array; sampleRate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (
    bytes.byteLength >= 44 &&
    view.getUint32(0, false) === 0x52494646 &&
    view.getUint32(8, false) === 0x57415645
  ) {
    let offset = 12;
    let sampleRate = fallbackSampleRate;
    let channels = 1;
    let bitsPerSample = 16;
    let dataOffset = -1;
    let dataSize = 0;

    while (offset + 8 <= bytes.byteLength) {
      const chunkId = view.getUint32(offset, false);
      const chunkSize = view.getUint32(offset + 4, true);
      const bodyOffset = offset + 8;

      if (chunkId === 0x666d7420) {
        channels = view.getUint16(bodyOffset + 2, true) || 1;
        sampleRate = view.getUint32(bodyOffset + 4, true) || fallbackSampleRate;
        bitsPerSample = view.getUint16(bodyOffset + 14, true) || 16;
      } else if (chunkId === 0x64617461) {
        dataOffset = bodyOffset;
        dataSize = Math.min(chunkSize, bytes.byteLength - bodyOffset);
        break;
      }

      offset = bodyOffset + chunkSize + (chunkSize % 2);
    }

    if (dataOffset >= 0 && dataSize >= 2 && bitsPerSample === 16) {
      const totalSamples = Math.floor(dataSize / 2);
      const frameCount = Math.floor(totalSamples / channels);
      const pcm = new Int16Array(frameCount);

      if (channels === 1) {
        for (let i = 0; i < frameCount; i++) {
          pcm[i] = view.getInt16(dataOffset + i * 2, true);
        }
      } else {
        for (let i = 0; i < frameCount; i++) {
          let sum = 0;
          for (let c = 0; c < channels; c++) {
            sum += view.getInt16(dataOffset + (i * channels + c) * 2, true);
          }
          pcm[i] = Math.round(sum / channels);
        }
      }
      return { pcm, sampleRate };
    }
  }

  const sampleCount = Math.floor(bytes.byteLength / 2);
  const pcm = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    pcm[i] = view.getInt16(i * 2, true);
  }
  return { pcm, sampleRate: fallbackSampleRate };
}

/**
 * Lightly trims excessive leading/trailing dead silence from a synthesized chunk
 * and applies a subtle 12ms raised-cosine fade in/out so concatenated chunks
 * transition seamlessly without clicks or pops.
 */
export function conditionChunkPcm(
  rawPcm: Int16Array,
  sampleRate: number,
  options?: { trimThreshold?: number; keepEdgePadSec?: number }
): Int16Array {
  if (rawPcm.length === 0) return rawPcm;

  const trimThreshold = options?.trimThreshold ?? 140;
  const padSamples = Math.floor(sampleRate * (options?.keepEdgePadSec ?? 0.055));

  let firstLoud = 0;
  while (firstLoud < rawPcm.length && Math.abs(rawPcm[firstLoud]) < trimThreshold) {
    firstLoud++;
  }

  let lastLoud = rawPcm.length - 1;
  while (lastLoud > firstLoud && Math.abs(rawPcm[lastLoud]) < trimThreshold) {
    lastLoud--;
  }

  const start = Math.max(0, firstLoud - padSamples);
  const end = Math.min(rawPcm.length, lastLoud + padSamples + 1);
  if (end <= start) return rawPcm;

  const out = rawPcm.slice(start, end);

  const fadeLen = Math.min(Math.floor(sampleRate * 0.012), Math.floor(out.length / 4));
  for (let i = 0; i < fadeLen; i++) {
    const gain = 0.5 * (1 - Math.cos((Math.PI * i) / fadeLen));
    out[i] = Math.round(out[i] * gain);
    out[out.length - 1 - i] = Math.round(out[out.length - 1 - i] * gain);
  }

  return out;
}

export function computePeaksFromPcm(
  pcm: Int16Array,
  sampleRate: number,
  bucketsPerSecond = PEAK_BUCKETS_PER_SEC
): number[] {
  if (pcm.length === 0) return [];
  const samplesPerBucket = Math.max(1, Math.floor(sampleRate / bucketsPerSecond));
  const numBuckets = Math.max(1, Math.ceil(pcm.length / samplesPerBucket));
  const peaks: number[] = new Array(numBuckets * 2);

  for (let b = 0; b < numBuckets; b++) {
    const start = b * samplesPerBucket;
    const end = Math.min(pcm.length, start + samplesPerBucket);
    let minVal = 1;
    let maxVal = -1;

    for (let i = start; i < end; i++) {
      const v = pcm[i] / 32768;
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }

    if (minVal > maxVal) {
      minVal = 0;
      maxVal = 0;
    }

    peaks[b * 2] = Number(minVal.toFixed(4));
    peaks[b * 2 + 1] = Number(maxVal.toFixed(4));
  }

  return peaks;
}

export function createWavHeader(dataByteLength: number, sampleRate = SAMPLE_RATE): Uint8Array {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;

  view.setUint32(0, 0x52494646, false);
  view.setUint32(4, 36 + dataByteLength, true);
  view.setUint32(8, 0x57415645, false);
  view.setUint32(12, 0x666d7420, false);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  view.setUint32(36, 0x64617461, false);
  view.setUint32(40, dataByteLength, true);

  return new Uint8Array(header);
}

export function buildMasterWavBlob(
  chunks: Array<{ pcmBuffer: ArrayBuffer; gapAfterSec?: number }>,
  sampleRate = SAMPLE_RATE
): { blob: Blob; totalDurationSec: number; totalBytes: number } {
  const parts: BlobPart[] = [];
  let dataByteLength = 0;

  for (const chunk of chunks) {
    dataByteLength += chunk.pcmBuffer.byteLength;
    if (chunk.gapAfterSec && chunk.gapAfterSec > 0) {
      const gapSamples = Math.floor(sampleRate * chunk.gapAfterSec);
      dataByteLength += gapSamples * 2;
    }
  }

  const header = createWavHeader(dataByteLength, sampleRate);
  parts.push(header.buffer.slice(0) as ArrayBuffer);

  for (const chunk of chunks) {
    parts.push(chunk.pcmBuffer);
    if (chunk.gapAfterSec && chunk.gapAfterSec > 0) {
      const gapSamples = Math.floor(sampleRate * chunk.gapAfterSec);
      parts.push(new Uint8Array(gapSamples * 2));
    }
  }

  const totalDurationSec = dataByteLength / (sampleRate * 2);
  return {
    blob: new Blob(parts, { type: "audio/wav" }),
    totalDurationSec,
    totalBytes: 44 + dataByteLength,
  };
}

export async function sliceWavBlob(
  masterBlob: Blob,
  startSec: number,
  endSec: number,
  sampleRate = SAMPLE_RATE
): Promise<Blob> {
  const headerSize = 44;
  const bytesPerSecond = sampleRate * 2;
  const dataSize = Math.max(0, masterBlob.size - headerSize);

  const rawStartByte = Math.floor(Math.max(0, startSec) * bytesPerSecond);
  const rawEndByte = Math.floor(Math.max(startSec, endSec) * bytesPerSecond);

  const startByte = headerSize + Math.min(dataSize, rawStartByte - (rawStartByte % 2));
  const endByte = headerSize + Math.min(dataSize, rawEndByte - (rawEndByte % 2));

  const pcmSlice = masterBlob.slice(startByte, Math.max(startByte, endByte));
  const newHeader = createWavHeader(pcmSlice.size, sampleRate);

  return new Blob([newHeader.buffer.slice(0) as ArrayBuffer, pcmSlice], { type: "audio/wav" });
}
