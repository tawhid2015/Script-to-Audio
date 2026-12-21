export type EngineMode = "builtin" | "gemini";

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

export interface UserApiKeyEntry {
  id: string;
  label: string;
  key: string; // Stored strictly in browser localStorage only
  enabled: boolean;
  addedAt: number;
}

export interface ApiKeyRuntimeState {
  status: "ready" | "active" | "cooldown" | "invalid";
  cooldownUntil?: number;
  lastError?: string;
  successCount: number;
  errorCount: number;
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
  lineIndices: number[];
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

export interface SessionRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  engineMode?: EngineMode;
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
  pcmBuffer: ArrayBuffer;
  sampleRate: number;
  durationSec: number;
  byteSize: number;
  peaks: number[];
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
