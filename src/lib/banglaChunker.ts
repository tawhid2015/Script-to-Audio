import type { ScriptLine, TtsChunkPlan } from "../types";

// Target characters per TTS API chunk (~20-35 seconds of natural Bangla speech)
const TARGET_CHUNK_CHARS = 440;
const HARD_MAX_CHUNK_CHARS = 650;

// Approximate Bangla reading speed for pre-generation time estimation
const BANGLA_WORDS_PER_MINUTE = 132;

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function estimateDurationSeconds(text: string): number {
  const words = countWords(text);
  if (words === 0) return 0;
  return (words / BANGLA_WORDS_PER_MINUTE) * 60;
}

export function computeTextWeight(text: string): number {
  // Count phonetic-bearing characters (ignore whitespace and punctuation)
  const cleaned = text.replace(/[\s।,;:!?'"“”‘’()[\]{}\-—–…]/g, "");
  return Math.max(1, cleaned.length);
}

/**
 * Splits a long Bangla (or mixed Bangla/English) script into ordered ScriptLine items
 * preserving exact character offsets (`startChar`, `endChar`), then groups lines into
 * natural speaking chunks respecting sentence boundaries (`।`, `?`, `!`, newlines).
 */
export function parseBanglaScript(rawText: string): {
  lines: ScriptLine[];
  chunks: TtsChunkPlan[];
} {
  const text = rawText.replace(/\r\n/g, "\n");
  if (!text.trim()) {
    return { lines: [], chunks: [] };
  }

  const lines: ScriptLine[] = [];
  const paragraphRegex = /[^\n]+/g;
  let paragraphMatch: RegExpExecArray | null;
  let paragraphIndex = 0;

  while ((paragraphMatch = paragraphRegex.exec(text)) !== null) {
    const pText = paragraphMatch[0];
    const pStart = paragraphMatch.index;

    if (!pText.trim()) continue;

    // Split paragraph on Bangla dari (।), ?, !, ellipsis, or English sentence enders
    // while keeping the punctuation attached to its sentence.
    const sentenceRegex = /[^।?!]+(?:[।?!]+["'”’)\]]*|$)/g;
    let sMatch: RegExpExecArray | null;

    while ((sMatch = sentenceRegex.exec(pText)) !== null) {
      const sRaw = sMatch[0];
      const leadingWs = sRaw.length - sRaw.trimStart().length;
      const trailingWs = sRaw.length - sRaw.trimEnd().length;
      const trimmed = sRaw.trim();
      if (!trimmed) continue;

      const sAbsStart = pStart + sMatch.index + leadingWs;
      const sAbsEnd = pStart + sMatch.index + sRaw.length - trailingWs;

      // If a single sentence is extraordinarily long (> HARD_MAX_CHUNK_CHARS), split on commas / semicolons / spaces
      if (trimmed.length > HARD_MAX_CHUNK_CHARS) {
        const subParts = splitLongSentence(trimmed, sAbsStart, HARD_MAX_CHUNK_CHARS - 80);
        for (const sub of subParts) {
          lines.push({
            id: `line-${lines.length}`,
            lineIndex: lines.length,
            paragraphIndex,
            text: sub.text,
            startChar: sub.startChar,
            endChar: sub.endChar,
            chunkIndex: 0,
            startTime: 0,
            endTime: 0,
            durationSec: 0,
            weight: computeTextWeight(sub.text),
          });
        }
      } else {
        lines.push({
          id: `line-${lines.length}`,
          lineIndex: lines.length,
          paragraphIndex,
          text: trimmed,
          startChar: sAbsStart,
          endChar: sAbsEnd,
          chunkIndex: 0,
          startTime: 0,
          endTime: 0,
          durationSec: 0,
          weight: computeTextWeight(trimmed),
        });
      }
    }

    paragraphIndex++;
  }

  // Group lines into natural speaking chunks
  const chunks: TtsChunkPlan[] = [];
  let currentIndices: number[] = [];
  let currentLen = 0;

  const flushChunk = (paragraphBreakAfter: boolean) => {
    if (currentIndices.length === 0) return;
    const chunkIndex = chunks.length;
    const parts: string[] = [];
    let prevPara = lines[currentIndices[0]].paragraphIndex;

    for (const li of currentIndices) {
      const line = lines[li];
      line.chunkIndex = chunkIndex;
      if (parts.length > 0) {
        parts.push(line.paragraphIndex !== prevPara ? "\n\n" : " ");
      }
      parts.push(line.text);
      prevPara = line.paragraphIndex;
    }

    chunks.push({
      chunkIndex,
      text: parts.join(""),
      paragraphBreakAfter,
      lineIndices: [...currentIndices],
      status: "pending",
      startTime: 0,
      endTime: 0,
      durationSec: 0,
      byteSize: 0,
    });
    currentIndices = [];
    currentLen = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nextLine = lines[i + 1];
    const addedLen = line.text.length + (currentIndices.length > 0 ? 2 : 0);

    // If adding this line exceeds HARD_MAX, flush before adding
    if (currentIndices.length > 0 && currentLen + addedLen > HARD_MAX_CHUNK_CHARS) {
      const prevParagraph = lines[currentIndices[currentIndices.length - 1]].paragraphIndex;
      flushChunk(line.paragraphIndex !== prevParagraph);
    }

    currentIndices.push(i);
    currentLen += addedLen;

    // Prefer breaking cleanly at paragraph boundaries when we already have a decent chunk
    const isEndOfParagraph = !nextLine || nextLine.paragraphIndex !== line.paragraphIndex;
    if (
      (isEndOfParagraph && currentLen >= TARGET_CHUNK_CHARS * 0.55) ||
      currentLen >= TARGET_CHUNK_CHARS
    ) {
      flushChunk(isEndOfParagraph);
    }
  }

  flushChunk(false);

  // Assign initial estimated timestamps so the UI has sane ordering even before generation
  let cursor = 0;
  for (const chunk of chunks) {
    const chunkEst = Math.max(1.2, estimateDurationSeconds(chunk.text));
    chunk.startTime = cursor;
    chunk.endTime = cursor + chunkEst;
    chunk.durationSec = chunkEst;
    alignLinesInsideChunk(lines, chunk, null, 24000);
    cursor = chunk.endTime + (chunk.paragraphBreakAfter ? 0.28 : 0.12);
  }

  return { lines, chunks };
}

function splitLongSentence(
  sentence: string,
  baseOffset: number,
  maxLen: number
): Array<{ text: string; startChar: number; endChar: number }> {
  const results: Array<{ text: string; startChar: number; endChar: number }> = [];
  let cursor = 0;

  while (cursor < sentence.length) {
    const remaining = sentence.length - cursor;
    if (remaining <= maxLen) {
      const slice = sentence.slice(cursor);
      const lead = slice.length - slice.trimStart().length;
      const trail = slice.length - slice.trimEnd().length;
      const t = slice.trim();
      if (t) {
        results.push({
          text: t,
          startChar: baseOffset + cursor + lead,
          endChar: baseOffset + sentence.length - trail,
        });
      }
      break;
    }

    const windowText = sentence.slice(cursor, cursor + maxLen);
    // Prefer splitting at comma, semicolon, colon, or em-dash
    let splitPos = Math.max(
      windowText.lastIndexOf(","),
      windowText.lastIndexOf(";"),
      windowText.lastIndexOf("—"),
      windowText.lastIndexOf("–"),
      windowText.lastIndexOf(":")
    );

    if (splitPos < maxLen * 0.45) {
      splitPos = windowText.lastIndexOf(" ");
    }
    if (splitPos <= 0) {
      splitPos = maxLen;
    } else {
      splitPos += 1;
    }

    const slice = sentence.slice(cursor, cursor + splitPos);
    const lead = slice.length - slice.trimStart().length;
    const trail = slice.length - slice.trimEnd().length;
    const t = slice.trim();
    if (t) {
      results.push({
        text: t,
        startChar: baseOffset + cursor + lead,
        endChar: baseOffset + cursor + splitPos - trail,
      });
    }
    cursor += splitPos;
  }

  return results;
}

/**
 * Aligns individual script lines inside a synthesized chunk.
 * Uses real acoustic pause detection (RMS energy valleys in the PCM buffer)
 * snapped near phonetic-weighted proportional positions so highlights follow natural speech!
 */
export function alignLinesInsideChunk(
  allLines: ScriptLine[],
  chunk: TtsChunkPlan,
  pcmSamples: Int16Array | null,
  sampleRate: number
): void {
  const idxs = chunk.lineIndices;
  if (idxs.length === 0) return;

  const start = chunk.startTime;
  const end = chunk.endTime;
  const duration = Math.max(0.05, end - start);

  if (idxs.length === 1) {
    const line = allLines[idxs[0]];
    line.startTime = start;
    line.endTime = end;
    line.durationSec = duration;
    return;
  }

  // Compute expected boundary offsets from character weights
  const totalWeight = idxs.reduce((sum, li) => sum + (allLines[li].weight || 1), 0);
  const boundaries: number[] = [0];
  let accumWeight = 0;

  for (let i = 0; i < idxs.length - 1; i++) {
    accumWeight += allLines[idxs[i]].weight || 1;
    const expectedSec = (accumWeight / totalWeight) * duration;
    boundaries.push(expectedSec);
  }
  boundaries.push(duration);

  // Refine interior boundaries by finding the quietest acoustic valley within ±12% of expected position
  if (pcmSamples && pcmSamples.length > sampleRate * 0.5) {
    const frameSize = Math.floor(sampleRate * 0.02); // 20ms frames
    const numFrames = Math.floor(pcmSamples.length / frameSize);

    if (numFrames > 10) {
      const energy = new Float32Array(numFrames);
      let maxEnergy = 0;

      for (let f = 0; f < numFrames; f++) {
        let sumSq = 0;
        const base = f * frameSize;
        for (let j = 0; j < frameSize; j++) {
          const s = pcmSamples[base + j] / 32768;
          sumSq += s * s;
        }
        const rms = Math.sqrt(sumSq / frameSize);
        energy[f] = rms;
        if (rms > maxEnergy) maxEnergy = rms;
      }

      // 3-frame smoothing so we detect genuine pauses between sentences
      const smoothEnergy = new Float32Array(numFrames);
      for (let f = 0; f < numFrames; f++) {
        const a = energy[Math.max(0, f - 1)];
        const b = energy[f];
        const c = energy[Math.min(numFrames - 1, f + 1)];
        smoothEnergy[f] = (a + b + c) / 3;
      }

      for (let b = 1; b < boundaries.length - 1; b++) {
        const prevBound = boundaries[b - 1] + 0.15;
        const nextBound = boundaries[b + 1] - 0.15;
        const expected = boundaries[b];
        const searchRadius = Math.max(0.4, Math.min(1.6, duration * 0.12));

        const searchStartSec = Math.max(prevBound, expected - searchRadius);
        const searchEndSec = Math.min(nextBound, expected + searchRadius);

        const fStart = Math.max(0, Math.floor((searchStartSec / duration) * numFrames));
        const fEnd = Math.min(numFrames - 1, Math.ceil((searchEndSec / duration) * numFrames));

        let bestFrame = Math.floor((expected / duration) * numFrames);
        let bestScore = Infinity;

        for (let f = fStart; f <= fEnd; f++) {
          const tSec = (f / numFrames) * duration;
          const distPenalty = Math.abs(tSec - expected) / (searchRadius || 1);
          const normEnergy = maxEnergy > 0 ? smoothEnergy[f] / maxEnergy : 0;
          // Prefer genuine low-energy silence valleys near the expected boundary
          const score = normEnergy * 3.0 + distPenalty * 0.55;
          if (score < bestScore) {
            bestScore = score;
            bestFrame = f;
          }
        }

        const snappedSec = (bestFrame / numFrames) * duration;
        if (snappedSec > prevBound && snappedSec < nextBound) {
          boundaries[b] = snappedSec;
        }
      }
    }
  }

  // Assign final timestamps to each line in this chunk
  for (let i = 0; i < idxs.length; i++) {
    const line = allLines[idxs[i]];
    line.startTime = start + boundaries[i];
    line.endTime = start + boundaries[i + 1];
    line.durationSec = Math.max(0.05, line.endTime - line.startTime);
  }
}

export function deriveSessionTitle(text: string): string {
  const firstLine = text
    .split(/\n+/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!firstLine) return "Untitled Bangla Script";
  const words = firstLine.split(/\s+/).slice(0, 7).join(" ");
  return words.length > 52 ? `${words.slice(0, 52)}…` : words;
}

export function formatTimecode(seconds: number, showMillis = true): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const millis = Math.floor((safe - Math.floor(safe)) * 1000);

  const hh = hours > 0 ? `${String(hours).padStart(2, "0")}:` : "00:";
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  if (!showMillis) {
    return `${hh}${mm}:${ss}`;
  }
  return `${hh}${mm}:${ss}.${String(millis).padStart(3, "0")}`;
}

export function formatShortTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Splits a Bangla chunk into natural spoken phrases <= maxLen chars so the built-in
 * unlimited TTS engine never clips mid-word and maintains authentic sentence pauses.
 */
export function splitIntoBuiltinPhrases(chunkText: string, maxLen = 175): string[] {
  const cleaned = chunkText.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const phrases: string[] = [];
  // First split by primary Bangla sentence endings (keeping punctuation)
  const rawSentences = cleaned.match(/[^।?!]+(?:[।?!]+["'”’)\]]*|$)/g) || [cleaned];

  const pushWrapped = (segment: string) => {
    let cursor = 0;
    const text = segment.trim();
    while (cursor < text.length) {
      if (text.length - cursor <= maxLen) {
        const tail = text.slice(cursor).trim();
        if (tail) phrases.push(tail);
        break;
      }
      const win = text.slice(cursor, cursor + maxLen);
      let cut = Math.max(
        win.lastIndexOf(","),
        win.lastIndexOf(";"),
        win.lastIndexOf("—"),
        win.lastIndexOf("–"),
        win.lastIndexOf(":")
      );
      if (cut < maxLen * 0.35) {
        cut = win.lastIndexOf(" ");
      }
      if (cut <= 0) cut = maxLen;
      else cut += 1;

      const part = text.slice(cursor, cursor + cut).trim();
      if (part) phrases.push(part);
      cursor += cut;
    }
  };

  let buffer = "";
  for (const s of rawSentences) {
    const trimmed = s.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxLen) {
      if (buffer) {
        phrases.push(buffer);
        buffer = "";
      }
      pushWrapped(trimmed);
    } else if (!buffer) {
      buffer = trimmed;
    } else if (buffer.length + 1 + trimmed.length <= maxLen) {
      buffer = `${buffer} ${trimmed}`;
    } else {
      phrases.push(buffer);
      buffer = trimmed;
    }
  }
  if (buffer) phrases.push(buffer);

  return phrases;
}
