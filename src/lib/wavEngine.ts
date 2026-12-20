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
 * Parses a RIFF/WAVE buffer (or treats input as raw L16 PCM if no RIFF header)
 * and extracts normalized mono Int16 PCM samples + sampleRate.
 */
export function extractPcmFromAudioBytes(
  bytes: Uint8Array,
  fallbackSampleRate = SAMPLE_RATE
): { pcm: Int16Array; sampleRate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Detect RIFF/WAVE signature
  if (
    bytes.byteLength >= 44 &&
    view.getUint32(0, false) === 0x52494646 && // "RIFF"
    view.getUint32(8, false) === 0x57415645 // "WAVE"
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
        // "fmt "
        channels = view.getUint16(bodyOffset + 2, true) || 1;
        sampleRate = view.getUint32(bodyOffset + 4, true) || fallbackSampleRate;
        bitsPerSample = view.getUint16(bodyOffset + 14, true) || 16;
      } else if (chunkId === 0x64617461) {
        // "data"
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
        // Downmix multi-channel to mono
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

  // Fallback: treat as raw headerless 16-bit little-endian mono PCM
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const pcm = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    pcm[i] = view.getInt16(i * 2, true);
  }
  return { pcm, sampleRate: fallbackSampleRate };
}

/**
 * Lightly trims excessive leading/trailing dead silence from a synthesized chunk
 * and applies a subtle 10ms raised-cosine fade in/out so concatenated chunks
 * transition seamlessly without clicks or pops.
 */
export function conditionChunkPcm(
  rawPcm: Int16Array,
  sampleRate: number,
  options?: { trimThreshold?: number; keepEdgePadSec?: number }
): Int16Array {
  if (rawPcm.length === 0) return rawPcm;

  const trimThreshold = options?.trimThreshold ?? 140; // ~-47dBFS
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

  // Soft 10ms fade-in & fade-out to eliminate any boundary DC clicks
  const fadeLen = Math.min(Math.floor(sampleRate * 0.01), Math.floor(out.length / 4));
  for (let i = 0; i < fadeLen; i++) {
    const gain = 0.5 * (1 - Math.cos((Math.PI * i) / fadeLen));
    out[i] = Math.round(out[i] * gain);
    out[out.length - 1 - i] = Math.round(out[out.length - 1 - i] * gain);
  }

  return out;
}

/**
 * Generates compact interleaved [min, max, min, max, ...] waveform peak buckets
 * in range [-1, 1] at `bucketsPerSecond` resolution.
 */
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

/**
 * Writes a standard 44-byte RIFF/WAVE header for mono 16-bit PCM.
 */
export function createWavHeader(dataByteLength: number, sampleRate = SAMPLE_RATE): Uint8Array {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;

  // "RIFF"
  view.setUint32(0, 0x52494646, false);
  view.setUint32(4, 36 + dataByteLength, true);
  // "WAVE"
  view.setUint32(8, 0x57415645, false);
  // "fmt "
  view.setUint32(12, 0x666d7420, false);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  // "data"
  view.setUint32(36, 0x64617461, false);
  view.setUint32(40, dataByteLength, true);

  return new Uint8Array(header);
}

/**
 * Builds a single contiguous WAV Blob from ordered PCM chunks + silent breath gaps.
 * Uses Blob parts directly so even a 1-hour (~172MB) track avoids unnecessary double memory copying!
 */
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

/**
 * Extracts a time-range selection [startSec, endSec] from a master WAV Blob
 * and wraps it in a standalone downloadable WAV Blob.
 */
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

  // Align to 2-byte sample boundaries
  const startByte = headerSize + Math.min(dataSize, rawStartByte - (rawStartByte % 2));
  const endByte = headerSize + Math.min(dataSize, rawEndByte - (rawEndByte % 2));

  const pcmSlice = masterBlob.slice(startByte, Math.max(startByte, endByte));
  const sliceDataLen = pcmSlice.size;
  const newHeader = createWavHeader(sliceDataLen, sampleRate);

  return new Blob([newHeader.buffer.slice(0) as ArrayBuffer, pcmSlice], { type: "audio/wav" });
}

/**
 * Creates a downloadable WAV Blob from a single chunk's PCM buffer.
 */
export function singlePcmToWavBlob(pcmBuffer: ArrayBuffer, sampleRate = SAMPLE_RATE): Blob {
  const header = createWavHeader(pcmBuffer.byteLength, sampleRate);
  return new Blob([header.buffer.slice(0) as ArrayBuffer, pcmBuffer], { type: "audio/wav" });
}
