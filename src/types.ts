export type TtsModelId = "gemini-3.8-flash-lite-tts" | "gemini-3.8-flash-tts";

export type BanglaLocale = "bn-BD" | "bn-IN";

export type NarrationStyleId =
  | "documentary"
  | "audiobook"
  | "news"
  | "conversational"
  | "storytelling"
  | "custom";

export interface VoiceOption {
  id: string;
  label: string;
  gender: "Female" | "Male";
  tone: string;
  recommendedFor: string;
}

export interface ScriptLine {
  id: string;
  lineIndex: number;
  paragraphIndex: number;
  text: string;
  startChar: number;
  endChar: number;
  chunkIndex: number;
  startTime: number; // seconds from track start
  endTime: number; // seconds from track start
  durationSec: number;
  weight: number;
}

export interface TtsChunkPlan {
  chunkIndex: number;
  text: string;
  paragraphBreakAfter: boolean;
  lineIndices: number[]; // indices into ScriptLine[]
  status: "pending" | "generating" | "ready" | "error";
  error?: string;
  startTime: number;
  endTime: number;
  durationSec: number;
  byteSize: number;
}

export interface Bookmark {
  id: string;
  timeSec: number;
  label: string;
  lineIndex?: number;
  createdAt: number;
}

export interface WaveformPeakBucket {
  min: number; // -1 to 1
  max: number; // -1 to 1
}

export interface SessionRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  voice: string;
  style: NarrationStyleId;
  customStyle: string;
  language: BanglaLocale;
  model: TtsModelId;
  wordCount: number;
  charCount: number;
  lineCount: number;
  chunkCount: number;
  completedChunks: number;
  totalDurationSec: number;
  audioBytes: number;
  textBytes: number;
  hasText: boolean;
  hasAudio: boolean;
  textSnippet: string;
  status: "draft" | "generating" | "paused" | "completed" | "error";
  bookmarks: Bookmark[];
}

export interface ScriptPayloadRecord {
  sessionId: string;
  text: string;
  lines: ScriptLine[];
  chunks: TtsChunkPlan[];
}

export interface AudioChunkRecord {
  key: string; // `${sessionId}::${chunkIndex}`
  sessionId: string;
  chunkIndex: number;
  pcmBuffer: ArrayBuffer; // Int16 mono 24kHz PCM (post-trim, post-fade)
  sampleRate: number;
  durationSec: number;
  byteSize: number;
  peaks: number[]; // interleaved [min, max, min, max, ...] quantized Int8 or Float
  bucketsPerSecond: number;
}

export interface TimeSelection {
  startSec: number;
  endSec: number;
}

export interface StorageSummary {
  sessionCount: number;
  audioBytes: number;
  textBytes: number;
  totalBytes: number;
}
