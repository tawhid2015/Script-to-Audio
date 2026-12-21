import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark as BookmarkIcon,
  Download,
  FileText,
  FileUp,
  HelpCircle,
  History,
  Moon,
  Sliders,
  Square,
  Sun,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import type {
  ApiKeyRuntimeState,
  AudioChunkRecord,
  BanglaLocale,
  Bookmark,
  EngineMode,
  NarrationStyleId,
  ScriptLine,
  SessionRecord,
  TimeSelection,
  TtsChunkPlan,
  TtsModelId,
  UserApiKeyEntry,
} from "./types";
import {
  NARRATION_STYLES,
  PEAK_BUCKETS_PER_SEC,
  SAMPLE_BANGLA_SCRIPT,
  SAMPLE_RATE,
  VOICE_OPTIONS,
} from "./lib/constants";
import {
  alignLinesInsideChunk,
  countWords,
  deriveSessionTitle,
  estimateDurationSeconds,
  formatShortTime,
  parseBanglaScript,
  splitIntoBuiltinPhrases,
} from "./lib/banglaChunker";
import {
  applyVocalWarmthDsp,
  base64ToUint8Array,
  buildMasterWavBlob,
  computePeaksFromPcm,
  concatPcmWithPause,
  conditionChunkPcm,
  decodeAudioBytesToPcm,
  extractPcmFromAudioBytes,
  sliceWavBlob,
} from "./lib/wavEngine";
import {
  clearBrowserApiKeys,
  loadApiPacingSec,
  loadBrowserApiKeys,
  loadEngineMode,
  parseBulkApiKeys,
  saveApiPacingSec,
  saveBrowserApiKeys,
  saveEngineMode,
} from "./lib/apiKeys";
import {
  clearAllHistory,
  computeStorageSummary,
  deleteSessionAudio,
  deleteSessionBookmarks,
  deleteSessionFull,
  deleteSessionText,
  getScriptPayload,
  getSessionAudioChunks,
  listSessions,
  saveAudioChunk,
  saveScriptPayload,
  upsertSession,
} from "./lib/historyDb";
import { AuditionDeck } from "./components/AuditionDeck";
import { SyncedScriptPane } from "./components/SyncedScriptPane";
import { HistoryView } from "./components/HistoryView";
import { RotaryKnob } from "./components/RotaryKnob";
import { ApiKeyVault } from "./components/ApiKeyVault";

type DockMode = "script" | "voice" | "history";
type DeckTab = "script" | "voice" | "markers";

function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function getUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function sanitizeFilename(title: string): string {
  const clean = title
    .replace(/[^\w\u0980-\u09FF\- ]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 48);
  return clean || "kotha-bangla-audio";
}

function createEmptySessionRecord(): SessionRecord {
  const now = Date.now();
  return {
    id: generateId(),
    title: "Untitled Bangla Script",
    createdAt: now,
    updatedAt: now,
    voice: "Kore",
    style: "documentary",
    customStyle: "",
    language: "bn-BD",
    model: "gemini-3.8-flash-lite-tts",
    wordCount: 0,
    charCount: 0,
    lineCount: 0,
    chunkCount: 0,
    completedChunks: 0,
    totalDurationSec: 0,
    audioBytes: 0,
    textBytes: 0,
    hasText: false,
    hasAudio: false,
    textSnippet: "",
    status: "draft",
    bookmarks: [],
  };
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem("kotha_theme") === "dark";
    } catch {
      return false;
    }
  });
  const [dockMode, setDockMode] = useState<DockMode>("script");
  const [deckTab, setDeckTab] = useState<DeckTab>("script");
  const [showGuide, setShowGuide] = useState(false);

  // Session & script state
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [sessionId, setSessionId] = useState<string>(() => generateId());
  const [scriptText, setScriptText] = useState("");
  const [lines, setLines] = useState<ScriptLine[]>([]);
  const [chunks, setChunks] = useState<TtsChunkPlan[]>([]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [createdAt, setCreatedAt] = useState<number>(() => Date.now());

  // Engine Mode: Default Mode 1 = Built-In Unlimited (no API key needed!)
  const [engineMode, setEngineMode] = useState<EngineMode>(() => loadEngineMode());
  const [userApiKeys, setUserApiKeys] = useState<UserApiKeyEntry[]>(() => loadBrowserApiKeys());
  const [keyRuntimeMap, setKeyRuntimeMap] = useState<Record<string, ApiKeyRuntimeState>>({});
  const [pacingDelaySec, setPacingDelaySec] = useState<number>(() => loadApiPacingSec());
  const [vocalWarmth, setVocalWarmth] = useState<number>(0.55);
  const [liveStatusNote, setLiveStatusNote] = useState<string>("");

  // Voice synthesis & analog knob settings
  const [voice, setVoice] = useState("Kore");
  const [style, setStyle] = useState<NarrationStyleId>("documentary");
  const [customStyle, setCustomStyle] = useState("");
  const [language, setLanguage] = useState<BanglaLocale>("bn-BD");
  const [model, setModel] = useState<TtsModelId>("gemini-3.8-flash-lite-tts");
  const [isPreviewingVoice, setIsPreviewingVoice] = useState(false);
  const [sentenceGapSec, setSentenceGapSec] = useState(0.14);
  const [paragraphGapSec, setParagraphGapSec] = useState(0.32);
  const [naturalGapsEnabled, setNaturalGapsEnabled] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);

  // Generation control state
  const [genStatus, setGenStatus] = useState<
    "idle" | "generating" | "paused" | "completed" | "error"
  >("idle");
  const [genError, setGenError] = useState<string | null>(null);
  const [currentChunkIdx, setCurrentChunkIdx] = useState<number>(-1);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const keyCursorRef = useRef(0);
  const keyRuntimeRef = useRef<Record<string, ApiKeyRuntimeState>>({});
  const userApiKeysRef = useRef<UserApiKeyEntry[]>(userApiKeys);
  userApiKeysRef.current = userApiKeys;

  // Audio playback & waveform state
  const [peaks, setPeaks] = useState<number[]>([]);
  const [totalDurationSec, setTotalDurationSec] = useState(0);
  const [audioBytes, setAudioBytes] = useState(0);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [selection, setSelection] = useState<TimeSelection | null>(null);
  const [loopSelection, setLoopSelection] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [volume, setVolume] = useState(0.95);
  const [isMuted, setIsMuted] = useState(false);
  const [playSelStopAt, setPlaySelStopAt] = useState<number | null>(null);

  // UI feedback
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Refs
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const masterBlobRef = useRef<Blob | null>(null);
  const masterUrlRef = useRef<string | null>(null);
  const chunkRecordsRef = useRef<Map<number, AudioChunkRecord>>(new Map());
  const abortControllerRef = useRef<AbortController | null>(null);
  const stopFlagRef = useRef<"none" | "pause" | "cancel">("none");
  const toastTimerRef = useRef<number | null>(null);
  const saveDebounceRef = useRef<number | null>(null);
  const currentTimeRef = useRef(0);
  const playSelStopAtRef = useRef<number | null>(null);
  const loopSelectionRef = useRef(false);
  const selectionRef = useRef<TimeSelection | null>(null);

  currentTimeRef.current = currentTimeSec;
  playSelStopAtRef.current = playSelStopAt;
  loopSelectionRef.current = loopSelection;
  selectionRef.current = selection;

  // Sync Tailwind v4 dark mode class to <html>
  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    try {
      localStorage.setItem("kotha_theme", darkMode ? "dark" : "light");
    } catch {
      // ignore
    }
  }, [darkMode]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
    }, 3000);
  }, []);

  const refreshSessionsList = useCallback(async () => {
    try {
      const list = await listSessions();
      setSessions(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  // Build master WAV Blob & concatenated waveform peaks
  const rebuildMasterAudio = useCallback(
    (
      orderedChunks: TtsChunkPlan[],
      currentLines: ScriptLine[],
      autoPreservePlay = true,
      gapOverrides?: { sentGap: number; paraGap: number; enabled: boolean }
    ) => {
      const sGap = gapOverrides ? (gapOverrides.enabled ? gapOverrides.sentGap : 0.02) : naturalGapsEnabled ? sentenceGapSec : 0.02;
      const pGap = gapOverrides ? (gapOverrides.enabled ? gapOverrides.paraGap : 0.04) : naturalGapsEnabled ? paragraphGapSec : 0.04;

      const map = chunkRecordsRef.current;
      const readyPairs: Array<{
        plan: TtsChunkPlan;
        record: AudioChunkRecord;
        gapAfterSec: number;
      }> = [];

      for (const plan of orderedChunks) {
        const rec = map.get(plan.chunkIndex);
        if (rec) {
          readyPairs.push({
            plan,
            record: rec,
            gapAfterSec: plan.paragraphBreakAfter ? pGap : sGap,
          });
        }
      }

      if (readyPairs.length === 0) {
        if (masterUrlRef.current) {
          URL.revokeObjectURL(masterUrlRef.current);
          masterUrlRef.current = null;
        }
        masterBlobRef.current = null;
        setPeaks([]);
        setTotalDurationSec(0);
        setAudioBytes(0);
        return {
          totalDurationSec: 0,
          totalBytes: 0,
          updatedLines: currentLines,
          updatedChunks: orderedChunks,
        };
      }

      const updatedChunks = orderedChunks.map((c) => ({ ...c }));
      const updatedLines = currentLines.map((l) => ({ ...l }));
      const combinedPeaks: number[] = [];

      let cursorSec = 0;
      for (const { plan, record, gapAfterSec } of readyPairs) {
        const targetPlan = updatedChunks[plan.chunkIndex];
        const pcmSamples = new Int16Array(record.pcmBuffer);
        const startSec = cursorSec;
        const endSec = cursorSec + record.durationSec;

        if (targetPlan) {
          targetPlan.status = "ready";
          targetPlan.startTime = startSec;
          targetPlan.endTime = endSec;
          targetPlan.durationSec = record.durationSec;
          targetPlan.byteSize = record.byteSize;
          alignLinesInsideChunk(updatedLines, targetPlan, pcmSamples, record.sampleRate);
        }

        for (let i = 0; i < record.peaks.length; i++) {
          combinedPeaks.push(record.peaks[i]);
        }
        const gapBuckets = Math.round(gapAfterSec * PEAK_BUCKETS_PER_SEC);
        for (let g = 0; g < gapBuckets * 2; g++) {
          combinedPeaks.push(0);
        }

        cursorSec = endSec + gapAfterSec;
      }

      for (const c of updatedChunks) {
        if (!map.has(c.chunkIndex)) {
          const est = Math.max(1.2, estimateDurationSeconds(c.text));
          c.startTime = cursorSec;
          c.endTime = cursorSec + est;
          c.durationSec = est;
          alignLinesInsideChunk(updatedLines, c, null, SAMPLE_RATE);
          cursorSec = c.endTime + (c.paragraphBreakAfter ? pGap : sGap);
        }
      }

      const { blob, totalDurationSec: masterDur, totalBytes } = buildMasterWavBlob(
        readyPairs.map((p) => ({
          pcmBuffer: p.record.pcmBuffer,
          gapAfterSec: p.gapAfterSec,
        })),
        SAMPLE_RATE
      );

      const audio = audioRef.current;
      const wasPlaying = audio ? !audio.paused : false;
      const prevTime = audio ? audio.currentTime : 0;

      const nextUrl = URL.createObjectURL(blob);
      const oldUrl = masterUrlRef.current;
      masterUrlRef.current = nextUrl;
      masterBlobRef.current = blob;

      if (audio) {
        audio.src = nextUrl;
        audio.playbackRate = playbackRate;
        if ("preservesPitch" in audio) {
          (audio as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
        }
        audio.volume = isMuted ? 0 : volume;
        if (autoPreservePlay && prevTime > 0 && prevTime < masterDur) {
          audio.currentTime = prevTime;
        }
        if (autoPreservePlay && wasPlaying) {
          audio.play().catch(() => {});
        }
      }

      if (oldUrl) {
        setTimeout(() => URL.revokeObjectURL(oldUrl), 2500);
      }

      setPeaks(combinedPeaks);
      setTotalDurationSec(masterDur);
      setAudioBytes(totalBytes);

      return {
        totalDurationSec: masterDur,
        totalBytes,
        updatedLines,
        updatedChunks,
      };
    },
    [playbackRate, isMuted, volume, naturalGapsEnabled, sentenceGapSec, paragraphGapSec]
  );

  // Persist current session to IndexedDB
  const persistSessionSnapshot = useCallback(
    async (
      overrides?: Partial<{
        id: string;
        text: string;
        lines: ScriptLine[];
        chunks: TtsChunkPlan[];
        bookmarks: Bookmark[];
        totalDurationSec: number;
        audioBytes: number;
        status: SessionRecord["status"];
        voice: string;
        style: NarrationStyleId;
        customStyle: string;
        language: BanglaLocale;
        model: TtsModelId;
        engineMode: EngineMode;
        createdAt: number;
      }>
    ) => {
      const id = overrides?.id ?? sessionId;
      const text = overrides?.text ?? scriptText;
      const curLines = overrides?.lines ?? lines;
      const curChunks = overrides?.chunks ?? chunks;
      const curBookmarks = overrides?.bookmarks ?? bookmarks;
      const dur = overrides?.totalDurationSec ?? totalDurationSec;
      const aBytes = overrides?.audioBytes ?? audioBytes;
      const curVoice = overrides?.voice ?? voice;
      const curStyle = overrides?.style ?? style;
      const curCustom = overrides?.customStyle ?? customStyle;
      const curLang = overrides?.language ?? language;
      const curModel = overrides?.model ?? model;
      const curEngineMode = overrides?.engineMode ?? engineMode;
      const cAt = overrides?.createdAt ?? createdAt;

      const hasText = text.trim().length > 0;
      const completedChunks = curChunks.filter((c) => c.status === "ready").length;
      const hasAudio = completedChunks > 0 || aBytes > 0;
      if (!hasText && !hasAudio) return;

      const words = countWords(text);
      const textBytes = getUtf8ByteLength(text);
      const snippet = text.replace(/\s+/g, " ").trim().slice(0, 140);

      let status: SessionRecord["status"] = overrides?.status ?? "draft";
      if (!overrides?.status) {
        if (completedChunks > 0 && completedChunks === curChunks.length && curChunks.length > 0) {
          status = "completed";
        } else if (genStatus === "generating") {
          status = "generating";
        } else if (genStatus === "paused") {
          status = "paused";
        } else if (genStatus === "error") {
          status = "error";
        }
      }

      const record: SessionRecord = {
        id,
        title: hasText ? deriveSessionTitle(text) : "Untitled Audio Session",
        createdAt: cAt,
        updatedAt: Date.now(),
        voice: curVoice,
        style: curStyle,
        customStyle: curCustom,
        language: curLang,
        model: curModel,
        engineMode: curEngineMode,
        wordCount: words,
        charCount: text.length,
        lineCount: curLines.length,
        chunkCount: curChunks.length,
        completedChunks,
        totalDurationSec: dur,
        audioBytes: aBytes,
        textBytes,
        hasText,
        hasAudio,
        textSnippet: hasText ? snippet : "(No saved text)",
        status,
        bookmarks: curBookmarks,
      };

      try {
        await upsertSession(record);
        await saveScriptPayload({
          sessionId: id,
          text,
          lines: curLines,
          chunks: curChunks,
        });
        await refreshSessionsList();
      } catch (err) {
        console.warn("Auto-save skipped:", err);
      }
    },
    [
      sessionId,
      scriptText,
      lines,
      chunks,
      bookmarks,
      totalDurationSec,
      audioBytes,
      voice,
      style,
      customStyle,
      language,
      model,
      engineMode,
      createdAt,
      genStatus,
      refreshSessionsList,
    ]
  );

  // Load saved session
  const openSession = useCallback(
    async (targetId: string, switchView = true) => {
      if (abortControllerRef.current) {
        stopFlagRef.current = "cancel";
        abortControllerRef.current.abort();
      }

      const all = await listSessions();
      setSessions(all);
      const meta = all.find((s) => s.id === targetId);
      if (!meta) return;

      const script = await getScriptPayload(targetId);
      const audioChunks = await getSessionAudioChunks(targetId);

      if (audioRef.current) audioRef.current.pause();
      setIsPlaying(false);
      setCurrentTimeSec(0);
      setSelection(null);
      setPlaySelStopAt(null);
      setGenError(null);

      setSessionId(meta.id);
      setCreatedAt(meta.createdAt);
      setVoice(meta.voice);
      setStyle(meta.style);
      setCustomStyle(meta.customStyle || "");
      setLanguage(meta.language || "bn-BD");
      setModel(meta.model || "gemini-3.8-flash-lite-tts");
      setBookmarks(meta.bookmarks || []);

      const nextText = script?.text || "";
      setScriptText(nextText);

      let nextLines = script?.lines || [];
      let nextChunks = script?.chunks || [];
      if (nextText && nextLines.length === 0) {
        const parsed = parseBanglaScript(nextText);
        nextLines = parsed.lines;
        nextChunks = parsed.chunks;
      }

      chunkRecordsRef.current = new Map();
      for (const rec of audioChunks) {
        chunkRecordsRef.current.set(rec.chunkIndex, rec);
      }

      if (audioChunks.length > 0 && nextChunks.length > 0) {
        const rebuilt = rebuildMasterAudio(nextChunks, nextLines, false);
        setLines(rebuilt.updatedLines);
        setChunks(rebuilt.updatedChunks);
        const readyCount = rebuilt.updatedChunks.filter((c) => c.status === "ready").length;
        setGenStatus(readyCount === rebuilt.updatedChunks.length ? "completed" : "paused");
      } else {
        if (masterUrlRef.current) {
          URL.revokeObjectURL(masterUrlRef.current);
          masterUrlRef.current = null;
        }
        masterBlobRef.current = null;
        setPeaks([]);
        setTotalDurationSec(0);
        setAudioBytes(0);
        setLines(nextLines);
        setChunks(nextChunks);
        setGenStatus("idle");
      }

      if (switchView) {
        setDockMode("script");
        setDeckTab("script");
      }
    },
    [rebuildMasterAudio]
  );

  // Initial mount: restore last session automatically
  useEffect(() => {
    let mounted = true;
    (async () => {
      const list = await listSessions();
      if (!mounted) return;
      setSessions(list);
      if (list.length > 0) {
        await openSession(list[0].id, false);
      }
    })();
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-stitch audio live when user adjusts pause length knobs (debounced slightly)
  const gapApplyTimerRef = useRef<number | null>(null);
  const applyPauseKnobs = useCallback(
    (sentGap: number, paraGap: number, enabled: boolean) => {
      if (chunkRecordsRef.current.size === 0 || chunks.length === 0) return;
      if (gapApplyTimerRef.current) window.clearTimeout(gapApplyTimerRef.current);
      gapApplyTimerRef.current = window.setTimeout(() => {
        const rebuilt = rebuildMasterAudio(chunks, lines, true, {
          sentGap,
          paraGap,
          enabled,
        });
        setLines(rebuilt.updatedLines);
        setChunks(rebuilt.updatedChunks);
      }, 120);
    },
    [chunks, lines, rebuildMasterAudio]
  );

  const handleScriptChange = (nextText: string) => {
    setScriptText(nextText);
    const hasReadyAudio = chunkRecordsRef.current.size > 0;
    const parsed = parseBanglaScript(nextText);
    if (!hasReadyAudio) {
      setLines(parsed.lines);
      setChunks(parsed.chunks);
      setGenStatus("idle");
    }
    if (saveDebounceRef.current) window.clearTimeout(saveDebounceRef.current);
    saveDebounceRef.current = window.setTimeout(() => {
      void persistSessionSnapshot({
        text: nextText,
        lines: hasReadyAudio ? lines : parsed.lines,
        chunks: hasReadyAudio ? chunks : parsed.chunks,
      });
    }, 850);
  };

  const handleNewSession = () => {
    if (abortControllerRef.current) {
      stopFlagRef.current = "cancel";
      abortControllerRef.current.abort();
    }
    if (audioRef.current) audioRef.current.pause();
    if (masterUrlRef.current) {
      URL.revokeObjectURL(masterUrlRef.current);
      masterUrlRef.current = null;
    }
    masterBlobRef.current = null;
    chunkRecordsRef.current = new Map();

    const fresh = createEmptySessionRecord();
    setSessionId(fresh.id);
    setCreatedAt(fresh.createdAt);
    setScriptText("");
    setLines([]);
    setChunks([]);
    setBookmarks([]);
    setPeaks([]);
    setTotalDurationSec(0);
    setAudioBytes(0);
    setCurrentTimeSec(0);
    setIsPlaying(false);
    setSelection(null);
    setPlaySelStopAt(null);
    setGenStatus("idle");
    setGenError(null);
    setCurrentChunkIdx(-1);
    setDockMode("script");
    setDeckTab("script");
    showToast("Ready for a new Bangla script");
  };

  const handleLoadSample = () => {
    if (audioRef.current) audioRef.current.pause();
    chunkRecordsRef.current = new Map();
    if (masterUrlRef.current) {
      URL.revokeObjectURL(masterUrlRef.current);
      masterUrlRef.current = null;
    }
    masterBlobRef.current = null;
    setPeaks([]);
    setTotalDurationSec(0);
    setAudioBytes(0);
    setCurrentTimeSec(0);
    setIsPlaying(false);
    setSelection(null);

    const parsed = parseBanglaScript(SAMPLE_BANGLA_SCRIPT);
    setScriptText(SAMPLE_BANGLA_SCRIPT);
    setLines(parsed.lines);
    setChunks(parsed.chunks);
    setGenStatus("idle");
    setGenError(null);
    void persistSessionSnapshot({
      text: SAMPLE_BANGLA_SCRIPT,
      lines: parsed.lines,
      chunks: parsed.chunks,
      totalDurationSec: 0,
      audioBytes: 0,
      status: "draft",
    });
    showToast("Loaded sample Bangla script");
  };

  const loadTextFile = async (file: File) => {
    const ext = file.name.split(".").pop()?.toLowerCase() || "";
    if (!["txt", "md", "srt", "text", "log"].includes(ext) && !file.type.startsWith("text/")) {
      showToast("Upload a UTF-8 plain text file (.txt, .md, or .srt)");
      return;
    }
    try {
      const content = await file.text();
      if (!content.trim()) {
        showToast("The selected file is empty");
        return;
      }
      if (audioRef.current) audioRef.current.pause();
      chunkRecordsRef.current = new Map();
      if (masterUrlRef.current) {
        URL.revokeObjectURL(masterUrlRef.current);
        masterUrlRef.current = null;
      }
      masterBlobRef.current = null;
      setPeaks([]);
      setTotalDurationSec(0);
      setAudioBytes(0);
      setCurrentTimeSec(0);
      setIsPlaying(false);
      setSelection(null);

      const parsed = parseBanglaScript(content);
      setScriptText(content);
      setLines(parsed.lines);
      setChunks(parsed.chunks);
      setGenStatus("idle");
      setGenError(null);
      setDockMode("script");
      setDeckTab("script");
      await persistSessionSnapshot({
        text: content,
        lines: parsed.lines,
        chunks: parsed.chunks,
        totalDurationSec: 0,
        audioBytes: 0,
        status: "draft",
      });
      showToast(`Loaded "${file.name}" (${countWords(content)} words)`);
    } catch {
      showToast("Could not read file. Ensure UTF-8 plain text.");
    }
  };

  const updateKeyRuntime = (id: string, patch: Partial<ApiKeyRuntimeState>) => {
    const prev = keyRuntimeRef.current[id] || {
      status: "ready" as const,
      successCount: 0,
      errorCount: 0,
    };
    const next: ApiKeyRuntimeState = { ...prev, ...patch };
    keyRuntimeRef.current = { ...keyRuntimeRef.current, [id]: next };
    setKeyRuntimeMap({ ...keyRuntimeRef.current });
  };

  const handleEngineModeChange = (nextMode: EngineMode) => {
    setEngineMode(nextMode);
    saveEngineMode(nextMode);
    setGenError(null);
    showToast(
      nextMode === "builtin"
        ? "Mode 1: Built-In Unlimited Bangla Voice active"
        : "Mode 2: Gemini Multi-Key API active"
    );
  };

  const handleAddApiKeys = (raw: string): number => {
    const additions = parseBulkApiKeys(raw, userApiKeys);
    if (additions.length === 0) {
      showToast("No new valid API keys found");
      return 0;
    }
    const merged = [...userApiKeys, ...additions];
    setUserApiKeys(merged);
    saveBrowserApiKeys(merged);
    showToast(`Saved ${additions.length} ${additions.length === 1 ? "key" : "keys"} in this browser only`);
    return additions.length;
  };

  const handleToggleApiKey = (id: string) => {
    const next = userApiKeys.map((k) => (k.id === id ? { ...k, enabled: !k.enabled } : k));
    setUserApiKeys(next);
    saveBrowserApiKeys(next);
    updateKeyRuntime(id, { status: "ready", cooldownUntil: undefined });
  };

  const handleDeleteApiKey = (id: string) => {
    const next = userApiKeys.filter((k) => k.id !== id);
    setUserApiKeys(next);
    saveBrowserApiKeys(next);
    const copy = { ...keyRuntimeRef.current };
    delete copy[id];
    keyRuntimeRef.current = copy;
    setKeyRuntimeMap(copy);
    showToast("API key removed from browser");
  };

  const handleClearAllApiKeys = () => {
    setUserApiKeys([]);
    clearBrowserApiKeys();
    keyRuntimeRef.current = {};
    setKeyRuntimeMap({});
    showToast("All browser API keys cleared");
  };

  const waitAbortable = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      if (ms <= 0) {
        resolve();
        return;
      }
      if (signal.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const timer = window.setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        window.clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });

  const handlePreviewVoice = async () => {
    if (isPreviewingVoice) {
      previewAudioRef.current?.pause();
      setIsPreviewingVoice(false);
      return;
    }
    setIsPreviewingVoice(true);
    setGenError(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (engineMode === "gemini") {
        const usable = userApiKeys.find((k) => k.enabled);
        if (!usable) {
          throw new Error("Add a Gemini API key in Voice & Pacing (stored only in your browser), or switch to Built-In Unlimited mode.");
        }
        headers["x-gemini-api-key"] = usable.key;
      }

      const res = await fetch("/api/tts/preview", {
        method: "POST",
        headers,
        body: JSON.stringify({ engineMode, voice, style, customStyle, language, model }),
      });
      const data = (await res.json()) as {
        audioBase64?: string;
        mimeType?: string;
        error?: string;
      };
      if (!res.ok || !data.audioBase64) {
        throw new Error(data.error || "Could not preview voice.");
      }

      const bytes = base64ToUint8Array(data.audioBase64);
      let blob: Blob;
      if (engineMode === "builtin") {
        const { pcm, sampleRate } = await decodeAudioBytesToPcm(bytes, SAMPLE_RATE);
        const warm = applyVocalWarmthDsp(conditionChunkPcm(pcm, sampleRate), sampleRate, vocalWarmth);
        blob = buildMasterWavBlob([{ pcmBuffer: warm.buffer.slice(0) as ArrayBuffer }], sampleRate).blob;
      } else {
        blob = new Blob([bytes.buffer.slice(0) as ArrayBuffer], {
          type: data.mimeType || "audio/wav",
        });
      }

      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      previewAudioRef.current = audio;
      audio.onended = () => {
        setIsPreviewingVoice(false);
        URL.revokeObjectURL(url);
      };
      audio.onerror = () => {
        setIsPreviewingVoice(false);
        URL.revokeObjectURL(url);
      };
      await audio.play();
    } catch (err) {
      setIsPreviewingVoice(false);
      const msg = err instanceof Error ? err.message : "Voice preview failed.";
      setGenError(msg);
      showToast(msg);
    }
  };

  // Synthesize a single chunk using Mode 2 multi-key rotation + automatic cooldown failover
  const synthesizeChunkWithKeyRotation = async (
    text: string,
    signal: AbortSignal,
    chunkNumLabel: string
  ): Promise<{ audioBase64: string; mimeType: string }> => {
    let attemptsWithoutProgress = 0;

    while (true) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");

      const enabledKeys = userApiKeysRef.current.filter((k) => k.enabled);
      if (enabledKeys.length === 0) {
        throw new Error(
          "No active Gemini API keys saved in this browser. Add key(s) in Voice & Pacing or switch to Built-In Unlimited mode."
        );
      }

      const now = Date.now();
      const nonInvalidKeys = enabledKeys.filter((k) => keyRuntimeRef.current[k.id]?.status !== "invalid");
      if (nonInvalidKeys.length === 0) {
        throw new Error("All saved Gemini API keys appear invalid. Please check or replace your keys.");
      }

      // Find next ready key round-robin
      let chosen: UserApiKeyEntry | null = null;
      let shortestWaitMs = Infinity;

      for (let offset = 0; offset < nonInvalidKeys.length; offset++) {
        const idx = (keyCursorRef.current + offset) % nonInvalidKeys.length;
        const candidate = nonInvalidKeys[idx];
        const rt = keyRuntimeRef.current[candidate.id];
        if (rt?.status === "cooldown" && (rt.cooldownUntil || 0) > now) {
          shortestWaitMs = Math.min(shortestWaitMs, (rt.cooldownUntil || 0) - now);
          continue;
        }
        chosen = candidate;
        keyCursorRef.current = (idx + 1) % nonInvalidKeys.length;
        break;
      }

      // If all healthy keys are cooling down, wait gracefully with live countdown
      if (!chosen) {
        const waitMs = Math.max(1000, Math.min(shortestWaitMs, 180000));
        const endWait = Date.now() + waitMs;
        while (Date.now() < endWait) {
          const left = Math.max(1, Math.ceil((endWait - Date.now()) / 1000));
          setLiveStatusNote(`All keys cooling down · ${left}s`);
          await waitAbortable(Math.min(1000, endWait - Date.now()), signal);
        }
        continue;
      }

      setLiveStatusNote(`${chunkNumLabel} · ${chosen.label}`);
      updateKeyRuntime(chosen.id, { status: "active" });

      const response = await fetch("/api/tts/chunk", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-gemini-api-key": chosen.key,
        },
        body: JSON.stringify({
          text,
          voice,
          style,
          customStyle,
          language,
          model,
        }),
        signal,
      });

      const payload = (await response.json()) as {
        audioBase64?: string;
        mimeType?: string;
        error?: string;
        code?: string;
        retryAfterSec?: number;
      };

      if (response.ok && payload.audioBase64) {
        const prev = keyRuntimeRef.current[chosen.id];
        updateKeyRuntime(chosen.id, {
          status: "ready",
          cooldownUntil: undefined,
          lastError: undefined,
          successCount: (prev?.successCount || 0) + 1,
        });
        return {
          audioBase64: payload.audioBase64,
          mimeType: payload.mimeType || "audio/wav",
        };
      }

      const prev = keyRuntimeRef.current[chosen.id];
      if (response.status === 429 || payload.code === "RATE_LIMIT") {
        const cdSec = payload.retryAfterSec || 45;
        updateKeyRuntime(chosen.id, {
          status: "cooldown",
          cooldownUntil: Date.now() + cdSec * 1000,
          lastError: `Rate limit (${cdSec}s wait)`,
          errorCount: (prev?.errorCount || 0) + 1,
        });
        showToast(`${chosen.label} hit limit — rotating to next key`);
        continue;
      }

      if (response.status === 401 || response.status === 403 || payload.code === "INVALID_KEY") {
        updateKeyRuntime(chosen.id, {
          status: "invalid",
          lastError: payload.error || "Invalid key",
          errorCount: (prev?.errorCount || 0) + 1,
        });
        showToast(`${chosen.label} invalid — skipping to next key`);
        continue;
      }

      updateKeyRuntime(chosen.id, {
        status: "ready",
        lastError: payload.error,
        errorCount: (prev?.errorCount || 0) + 1,
      });
      attemptsWithoutProgress++;
      if (attemptsWithoutProgress >= 2) {
        throw new Error(payload.error || `Chunk ${chunkNumLabel} failed.`);
      }
      await waitAbortable(1500, signal);
    }
  };

  // Synthesize a single chunk using Mode 1: Built-In Unlimited Bangla TTS (zero API key!)
  const synthesizeChunkBuiltin = async (
    text: string,
    signal: AbortSignal,
    chunkNumLabel: string
  ): Promise<{ pcm: Int16Array; sampleRate: number }> => {
    const phrases = splitIntoBuiltinPhrases(text, 175);
    const decodedSegments: Int16Array[] = [];

    for (let p = 0; p < phrases.length; p++) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      setLiveStatusNote(`${chunkNumLabel} · phrase ${p + 1}/${phrases.length}`);

      const resp = await fetch("/api/tts/builtin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: phrases[p],
          language,
        }),
        signal,
      });

      const payload = (await resp.json()) as {
        audioBase64?: string;
        error?: string;
      };

      if (!resp.ok || !payload.audioBase64) {
        throw new Error(payload.error || "Built-in Bangla voice service failed temporarily.");
      }

      const mp3Bytes = base64ToUint8Array(payload.audioBase64);
      const { pcm } = await decodeAudioBytesToPcm(mp3Bytes, SAMPLE_RATE);
      const conditioned = conditionChunkPcm(pcm, SAMPLE_RATE, {
        trimThreshold: 110,
        keepEdgePadSec: 0.05,
      });
      const warmed = applyVocalWarmthDsp(conditioned, SAMPLE_RATE, vocalWarmth);
      decodedSegments.push(warmed);

      // Gentle 75ms pacing keeps connection steady on 1-hour scripts
      if (p < phrases.length - 1) {
        await waitAbortable(75, signal);
      }
    }

    const joined = concatPcmWithPause(decodedSegments, SAMPLE_RATE, 0.095);
    return { pcm: joined, sampleRate: SAMPLE_RATE };
  };

  const runSynthesis = async (mode: "fresh" | "resume") => {
    const trimmed = scriptText.trim();
    if (!trimmed) {
      showToast("Paste or open a Bangla script first");
      return;
    }

    if (engineMode === "gemini") {
      const enabledCount = userApiKeysRef.current.filter((k) => k.enabled).length;
      if (enabledCount === 0) {
        setDockMode("voice");
        setDeckTab("voice");
        setGenError(
          "Add at least one Gemini API key in Voice & Pacing (stored only in your browser), or switch to Built-In Unlimited mode."
        );
        return;
      }
    }

    let workingLines = lines;
    let workingChunks = chunks;

    if (mode === "fresh" || workingChunks.length === 0) {
      if (audioRef.current) audioRef.current.pause();
      setIsPlaying(false);
      setCurrentTimeSec(0);
      setSelection(null);
      await deleteSessionAudio(sessionId);
      chunkRecordsRef.current = new Map();
      const parsed = parseBanglaScript(scriptText);
      workingLines = parsed.lines;
      workingChunks = parsed.chunks;
      setLines(workingLines);
      setChunks(workingChunks);
      setPeaks([]);
      setTotalDurationSec(0);
      setAudioBytes(0);
    }

    setGenStatus("generating");
    setGenError(null);
    setLiveStatusNote("");
    stopFlagRef.current = "none";

    const controller = new AbortController();
    abortControllerRef.current = controller;

    await persistSessionSnapshot({
      text: scriptText,
      lines: workingLines,
      chunks: workingChunks,
      status: "generating",
    });

    const mutableChunks = workingChunks.map((c) => ({ ...c }));
    let mutableLines = workingLines.map((l) => ({ ...l }));
    const readStopFlag = (): "none" | "pause" | "cancel" => stopFlagRef.current;

    try {
      for (let i = 0; i < mutableChunks.length; i++) {
        if (readStopFlag() !== "none") break;
        if (chunkRecordsRef.current.has(mutableChunks[i].chunkIndex)) {
          mutableChunks[i].status = "ready";
          continue;
        }

        setCurrentChunkIdx(i);
        mutableChunks[i].status = "generating";
        mutableChunks[i].error = undefined;
        setChunks(mutableChunks.map((c) => ({ ...c })));

        const chunkLabel = `${i + 1}/${mutableChunks.length}`;
        let cleanPcm: Int16Array;
        let sampleRate = SAMPLE_RATE;

        if (engineMode === "builtin") {
          const built = await synthesizeChunkBuiltin(
            mutableChunks[i].text,
            controller.signal,
            chunkLabel
          );
          cleanPcm = built.pcm;
          sampleRate = built.sampleRate;
        } else {
          const apiResult = await synthesizeChunkWithKeyRotation(
            mutableChunks[i].text,
            controller.signal,
            chunkLabel
          );
          const rawBytes = base64ToUint8Array(apiResult.audioBase64);
          const extracted = extractPcmFromAudioBytes(rawBytes, SAMPLE_RATE);
          cleanPcm = conditionChunkPcm(extracted.pcm, extracted.sampleRate);
          sampleRate = extracted.sampleRate;
        }

        const chunkDurSec = cleanPcm.length / sampleRate;
        const chunkPeaks = computePeaksFromPcm(cleanPcm, sampleRate, PEAK_BUCKETS_PER_SEC);
        const pcmCopy = cleanPcm.buffer.slice(0) as ArrayBuffer;

        const chunkRecord: AudioChunkRecord = {
          key: `${sessionId}::${mutableChunks[i].chunkIndex}`,
          sessionId,
          chunkIndex: mutableChunks[i].chunkIndex,
          pcmBuffer: pcmCopy,
          sampleRate,
          durationSec: chunkDurSec,
          byteSize: pcmCopy.byteLength,
          peaks: chunkPeaks,
          bucketsPerSecond: PEAK_BUCKETS_PER_SEC,
        };

        await saveAudioChunk(chunkRecord);
        chunkRecordsRef.current.set(mutableChunks[i].chunkIndex, chunkRecord);

        mutableChunks[i].status = "ready";
        mutableChunks[i].durationSec = chunkDurSec;
        mutableChunks[i].byteSize = pcmCopy.byteLength;

        const rebuilt = rebuildMasterAudio(mutableChunks, mutableLines, true);
        mutableLines = rebuilt.updatedLines;
        for (let k = 0; k < rebuilt.updatedChunks.length; k++) {
          mutableChunks[k] = rebuilt.updatedChunks[k];
        }

        setLines(mutableLines.map((l) => ({ ...l })));
        setChunks(mutableChunks.map((c) => ({ ...c })));

        await persistSessionSnapshot({
          lines: mutableLines,
          chunks: mutableChunks,
          totalDurationSec: rebuilt.totalDurationSec,
          audioBytes: rebuilt.totalBytes,
          status: i === mutableChunks.length - 1 ? "completed" : "generating",
        });

        // Apply pacing delay between Gemini API chunks to keep free keys well below RPM limits
        if (
          engineMode === "gemini" &&
          pacingDelaySec > 0 &&
          i < mutableChunks.length - 1 &&
          readStopFlag() === "none"
        ) {
          await waitAbortable(Math.round(pacingDelaySec * 1000), controller.signal);
        }
      }

      const finalFlag = readStopFlag();
      if (finalFlag === "pause") {
        setGenStatus("paused");
        await persistSessionSnapshot({
          lines: mutableLines,
          chunks: mutableChunks,
          status: "paused",
        });
        showToast("Paused — progress auto-saved to history");
      } else if (finalFlag === "cancel") {
        setGenStatus(chunkRecordsRef.current.size > 0 ? "paused" : "idle");
      } else {
        setGenStatus("completed");
        setCurrentChunkIdx(-1);
        showToast("Full Bangla audio ready and saved");
      }
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") {
        if (readStopFlag() === "pause") {
          setGenStatus("paused");
          await persistSessionSnapshot({ status: "paused" });
        }
      } else {
        const msg = err instanceof Error ? err.message : "Audio synthesis failed.";
        setGenError(msg);
        setGenStatus("error");
        await persistSessionSnapshot({ status: "error" });
        showToast(msg);
      }
    } finally {
      abortControllerRef.current = null;
      setCurrentChunkIdx(-1);
      setLiveStatusNote("");
    }
  };

  const handlePauseGeneration = () => {
    stopFlagRef.current = "pause";
    abortControllerRef.current?.abort();
  };

  // High-precision rAF playhead clock
  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        const t = audio.currentTime;
        setCurrentTimeSec(t);

        const stopAt = playSelStopAtRef.current;
        if (stopAt !== null && t >= stopAt) {
          if (loopSelectionRef.current && selectionRef.current) {
            audio.currentTime = selectionRef.current.startSec;
          } else {
            audio.pause();
            audio.currentTime = stopAt;
            setPlaySelStopAt(null);
            setIsPlaying(false);
            return;
          }
        } else if (loopSelectionRef.current && selectionRef.current) {
          if (t >= selectionRef.current.endSec) {
            audio.currentTime = selectionRef.current.startSec;
          }
        }

        rafId = requestAnimationFrame(tick);
      }
    };
    if (isPlaying) rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [isPlaying]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = playbackRate;
    if ("preservesPitch" in audio) {
      (audio as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
    }
  }, [playbackRate]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = isMuted ? 0 : volume;
  }, [volume, isMuted]);

  const hasAudio = peaks.length > 0 && totalDurationSec > 0;

  const handleSeek = useCallback(
    (timeSec: number) => {
      const clamped = Math.max(0, Math.min(totalDurationSec || 0, timeSec));
      setPlaySelStopAt(null);
      setCurrentTimeSec(clamped);
      if (audioRef.current) audioRef.current.currentTime = clamped;
    },
    [totalDurationSec]
  );

  const handleStop = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setIsPlaying(false);
    setPlaySelStopAt(null);
    setCurrentTimeSec(0);
  }, []);

  const handleTogglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !hasAudio) return;
    if (audio.paused) {
      if (loopSelection && selection) {
        if (audio.currentTime < selection.startSec || audio.currentTime >= selection.endSec) {
          audio.currentTime = selection.startSec;
          setCurrentTimeSec(selection.startSec);
        }
      } else if (audio.currentTime >= totalDurationSec - 0.08) {
        audio.currentTime = 0;
        setCurrentTimeSec(0);
      }
      audio
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, [hasAudio, loopSelection, selection, totalDurationSec]);

  const handlePlaySelectionOnly = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !selection || !hasAudio) return;
    audio.currentTime = selection.startSec;
    setCurrentTimeSec(selection.startSec);
    setPlaySelStopAt(selection.endSec);
    audio
      .play()
      .then(() => setIsPlaying(true))
      .catch(() => {});
  }, [selection, hasAudio]);

  const activeLineIndex = useMemo(() => {
    if (!hasAudio || lines.length === 0) return -1;
    let lo = 0;
    let hi = lines.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const line = lines[mid];
      if (currentTimeSec < line.startTime) hi = mid - 1;
      else if (currentTimeSec > line.endTime) lo = mid + 1;
      else return line.lineIndex;
    }
    return Math.max(0, Math.min(lines.length - 1, hi));
  }, [hasAudio, lines, currentTimeSec]);

  const selectedLineIndices = useMemo(() => {
    const set = new Set<number>();
    if (!selection || lines.length === 0) return set;
    for (const line of lines) {
      if (!line.text) continue;
      if (line.endTime > selection.startSec + 0.05 && line.startTime < selection.endSec - 0.05) {
        set.add(line.lineIndex);
      }
    }
    return set;
  }, [selection, lines]);

  const handleStepLine = useCallback(
    (dir: -1 | 1) => {
      if (!hasAudio || lines.length === 0) return;
      const cur = activeLineIndex >= 0 ? activeLineIndex : 0;
      const targetLine = lines[Math.max(0, Math.min(lines.length - 1, cur + dir))];
      if (targetLine) handleSeek(targetLine.startTime);
    },
    [hasAudio, lines, activeLineIndex, handleSeek]
  );

  const handleJumpToLine = useCallback(
    (line: ScriptLine) => {
      if (!hasAudio) return;
      handleSeek(line.startTime);
      if (audioRef.current && audioRef.current.paused) {
        audioRef.current
          .play()
          .then(() => setIsPlaying(true))
          .catch(() => {});
      }
    },
    [hasAudio, handleSeek]
  );

  const handleSelectLineRange = useCallback(
    (startLine: ScriptLine, endLine: ScriptLine) => {
      const a = startLine.startTime <= endLine.startTime ? startLine : endLine;
      const b = startLine.startTime <= endLine.startTime ? endLine : startLine;
      const sel: TimeSelection = {
        startSec: a.startTime,
        endSec: Math.min(totalDurationSec || b.endTime, b.endTime),
      };
      setSelection(sel);
      handleSeek(sel.startSec);
    },
    [totalDurationSec, handleSeek]
  );

  const handleAddBookmark = useCallback(
    async (timeSec: number) => {
      const nearLine = lines.find((l) => timeSec >= l.startTime && timeSec <= l.endTime);
      const label = nearLine?.text
        ? nearLine.text.slice(0, 40) + (nearLine.text.length > 40 ? "…" : "")
        : `Marker at ${formatShortTime(timeSec)}`;
      const bm: Bookmark = {
        id: generateId(),
        timeSec,
        label,
        lineIndex: nearLine?.lineIndex,
        createdAt: Date.now(),
      };
      const next = [...bookmarks, bm];
      setBookmarks(next);
      await persistSessionSnapshot({ bookmarks: next });
      showToast(`Pinned marker at ${formatShortTime(timeSec)}`);
    },
    [lines, bookmarks, persistSessionSnapshot, showToast]
  );

  const handleDeleteBookmark = useCallback(
    async (bmId: string) => {
      const next = bookmarks.filter((b) => b.id !== bmId);
      setBookmarks(next);
      await persistSessionSnapshot({ bookmarks: next });
    },
    [bookmarks, persistSessionSnapshot]
  );

  const handleDownloadFull = () => {
    if (!masterBlobRef.current) return;
    triggerDownload(masterBlobRef.current, `${sanitizeFilename(deriveSessionTitle(scriptText))}.wav`);
    showToast("Exporting master WAV audio");
  };

  const handleDownloadSelection = async () => {
    if (!masterBlobRef.current || !selection) return;
    const clip = await sliceWavBlob(
      masterBlobRef.current,
      selection.startSec,
      selection.endSec,
      SAMPLE_RATE
    );
    triggerDownload(
      clip,
      `${sanitizeFilename(deriveSessionTitle(scriptText))}-${Math.floor(selection.startSec)}s-${Math.floor(selection.endSec)}s.wav`
    );
    showToast("Exporting selected audio clip");
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (dockMode === "history") return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "textarea" || tag === "input" || tag === "select") return;

      if (e.code === "Space") {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleSeek(currentTimeRef.current - 5);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleSeek(currentTimeRef.current + 5);
      } else if (e.key === "[") {
        e.preventDefault();
        handleStepLine(-1);
      } else if (e.key === "]") {
        e.preventDefault();
        handleStepLine(1);
      } else if (e.key.toLowerCase() === "l") {
        setLoopSelection((v) => !v);
      } else if (e.key.toLowerCase() === "m") {
        setIsMuted((v) => !v);
      } else if (e.key.toLowerCase() === "b" && hasAudio) {
        void handleAddBookmark(currentTimeRef.current);
      } else if (e.key === "Home") {
        handleSeek(0);
      } else if (e.key === "End") {
        handleSeek(totalDurationSec);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dockMode, handleTogglePlay, handleSeek, handleStepLine, hasAudio, handleAddBookmark, totalDurationSec]);

  // History deletion handlers
  const handleDeleteSessionText = async (targetId: string) => {
    await deleteSessionText(targetId);
    if (targetId === sessionId) {
      setScriptText("");
      setLines((prev) => prev.map((l) => ({ ...l, text: "" })));
      setChunks((prev) => prev.map((c) => ({ ...c, text: "" })));
    }
    await refreshSessionsList();
    showToast("Deleted saved text");
  };

  const handleDeleteSessionAudio = async (targetId: string) => {
    await deleteSessionAudio(targetId);
    if (targetId === sessionId) {
      if (audioRef.current) audioRef.current.pause();
      if (masterUrlRef.current) {
        URL.revokeObjectURL(masterUrlRef.current);
        masterUrlRef.current = null;
      }
      masterBlobRef.current = null;
      chunkRecordsRef.current = new Map();
      setPeaks([]);
      setTotalDurationSec(0);
      setAudioBytes(0);
      setCurrentTimeSec(0);
      setIsPlaying(false);
      setSelection(null);
      setGenStatus("idle");
      setChunks((prev) => prev.map((c) => ({ ...c, status: "pending", byteSize: 0 })));
    }
    await refreshSessionsList();
    showToast("Deleted saved audio");
  };

  const handleDeleteSessionBookmarks = async (targetId: string) => {
    await deleteSessionBookmarks(targetId);
    if (targetId === sessionId) setBookmarks([]);
    await refreshSessionsList();
    showToast("Cleared saved markers");
  };

  const handleDeleteSessionFull = async (targetId: string) => {
    await deleteSessionFull(targetId);
    const updatedList = await refreshSessionsList();
    if (targetId === sessionId) {
      if (updatedList.length > 0) await openSession(updatedList[0].id, false);
      else handleNewSession();
    }
    showToast("Session deleted from history");
  };

  const handleClearAllHistory = async () => {
    await clearAllHistory();
    setSessions([]);
    handleNewSession();
    showToast("All saved history cleared");
  };

  // Switch between bottom dock modes cleanly
  const selectDockMode = (mode: DockMode) => {
    setDockMode(mode);
    if (mode === "script") setDeckTab("script");
    if (mode === "voice") setDeckTab("voice");
  };

  const wordCount = useMemo(() => countWords(scriptText), [scriptText]);
  const estDurationSec = useMemo(() => estimateDurationSeconds(scriptText), [scriptText]);
  const readyChunkCount = useMemo(
    () => chunks.filter((c) => c.status === "ready").length,
    [chunks]
  );
  const progressPct =
    chunks.length > 0 ? Math.round((readyChunkCount / chunks.length) * 100) : 0;
  const hasPartialAudio = readyChunkCount > 0 && readyChunkCount < chunks.length;
  const storageSummary = useMemo(() => computeStorageSummary(sessions), [sessions]);
  const canGenerate = scriptText.trim().length > 0 && genStatus !== "generating";
  const selectedVoiceObj = VOICE_OPTIONS.find((v) => v.id === voice) || VOICE_OPTIONS[0];
  const enabledKeyCount = useMemo(
    () => userApiKeys.filter((k) => k.enabled).length,
    [userApiKeys]
  );
  const modeShortLabel = engineMode === "builtin" ? "UNLIMITED" : `API · ${enabledKeyCount} KEY${enabledKeyCount === 1 ? "" : "S"}`;
  const sessionBannerLabel = scriptText.trim()
    ? `${modeShortLabel} · ${deriveSessionTitle(scriptText)}`
    : `${modeShortLabel} · ${language} · READY`;

  return (
    <div className="min-h-screen w-full studio-desk flex flex-col text-[#2c2924] dark:text-[#ede9e0] transition-colors">
      {/* Hidden Audio Engine */}
      <audio
        ref={audioRef}
        preload="auto"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          setPlaySelStopAt(null);
        }}
      />

      {/* Hidden File Picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,.srt,text/plain"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void loadTextFile(file);
          e.target.value = "";
        }}
      />

      {/* Main Centered Studio Rack */}
      <div className="w-full max-w-[1280px] mx-auto px-4 sm:px-6 pt-5 pb-24 flex-1 flex flex-col gap-5">
        {/* TOP HEADER (matching screenshot: Serif brand left + tactile buttons & micro label right) */}
        <header className="flex flex-wrap items-center justify-between gap-4 px-1">
          <button
            type="button"
            onClick={() => selectDockMode("script")}
            className="flex items-baseline gap-2.5 group cursor-pointer whitespace-nowrap shrink-0"
          >
            <span className="relative font-serif-brand text-[34px] font-extrabold leading-none tracking-[-0.03em] text-[#4c463d] dark:text-[#f2ede2]">
              <span
                aria-hidden="true"
                className="inline-block w-3 h-1.5 rounded-full bg-gradient-to-r from-[#ff9f2e] to-[#f0760c] absolute -top-0.5 left-0.5 rotate-[-14deg]"
              />
              kotha
            </span>
            <span className="text-[11px] font-mono-tabular font-medium tracking-[0.22em] text-[#7a7367] dark:text-[#9c9486]">
              STUDIO
            </span>
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className={`h-9 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.08em] cursor-pointer whitespace-nowrap ${
                showGuide ? "hw-on-switch" : "hw-btn"
              }`}
            >
              <HelpCircle className="w-3.5 h-3.5" />
              GUIDE
            </button>

            <button
              type="button"
              onClick={() => selectDockMode(dockMode === "history" ? "script" : "history")}
              className={`h-9 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.08em] cursor-pointer whitespace-nowrap ${
                dockMode === "history" ? "hw-on-switch" : "hw-btn"
              }`}
            >
              <History className="w-3.5 h-3.5" />
              HISTORY ({sessions.length})
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((v) => !v)}
              className="hw-btn h-9 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.08em] cursor-pointer whitespace-nowrap"
              title="Toggle warm light / dark chassis"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5 text-[#f7b14d]" /> : <Moon className="w-3.5 h-3.5" />}
              {darkMode ? "LIGHT" : "DARK"}
            </button>

            <div className="hw-dock rounded-xl p-1 inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleEngineModeChange("builtin")}
                className={`h-7 px-3 rounded-lg text-[10.5px] font-semibold tracking-[0.07em] transition-colors cursor-pointer whitespace-nowrap ${
                  engineMode === "builtin"
                    ? "hw-on-switch"
                    : "text-[#6d665a] dark:text-[#9c9486] hover:text-[#2b2722] dark:hover:text-white"
                }`}
                title="Mode 1: Unlimited Bangla voice — no API key required"
              >
                1 · UNLIMITED
              </button>
              <button
                type="button"
                onClick={() => handleEngineModeChange("gemini")}
                className={`h-7 px-3 rounded-lg text-[10.5px] font-semibold tracking-[0.07em] transition-colors cursor-pointer whitespace-nowrap ${
                  engineMode === "gemini"
                    ? "hw-on-switch"
                    : "text-[#6d665a] dark:text-[#9c9486] hover:text-[#2b2722] dark:hover:text-white"
                }`}
                title="Mode 2: Gemini Studio API with multi-key rotation stored only in your browser"
              >
                2 · MULTI-KEY API
              </button>
            </div>

            <div className="hidden xl:block text-right pl-2 leading-tight">
              <div className="font-mono-tabular text-[10px] tracking-[0.14em] text-[#595246] dark:text-[#b2aa9c]">
                BANGLA VOICE · K-01
              </div>
              <div className="font-mono-tabular text-[9.5px] tracking-[0.12em] text-[#857d70] dark:text-[#867e70]">
                {engineMode === "builtin" ? "LOCAL UNLIMITED" : `${enabledKeyCount} KEY${enabledKeyCount === 1 ? "" : "S"} ACTIVE`} · {language}
              </div>
            </div>
          </div>
        </header>

        {/* Optional Quick Guide Card */}
        {showGuide && (
          <div className="hardware-panel rounded-[18px] px-5 py-4 flex flex-wrap items-center justify-between gap-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 flex-1 min-w-0 text-[#524c42] dark:text-[#cbc4b6]">
              <div>
                <div className="font-semibold text-[#2c2924] dark:text-[#f0ece3] mb-0.5">
                  1. Paste or upload script
                </div>
                Drop a long Bangla `.txt` file (25m–1h) or click Try Sample. Press Generate Voice.
              </div>
              <div>
                <div className="font-semibold text-[#2c2924] dark:text-[#f0ece3] mb-0.5">
                  2. Drag amber waveform to locate
                </div>
                Selecting any section auto-highlights its exact Bangla lines. Click any line to jump instantly.
              </div>
              <div>
                <div className="font-semibold text-[#2c2924] dark:text-[#f0ece3] mb-0.5">
                  3. Shortcuts &amp; auto-save
                </div>
                Space Play/Pause · [ / ] Prev/Next Line · L Loop · B Marker · Everything auto-saves locally.
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="hw-btn w-8 h-8 rounded-lg flex items-center justify-center shrink-0 cursor-pointer"
              aria-label="Close guide"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Error Strip */}
        {genError && (
          <div className="hardware-panel rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 text-xs border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-300">
            <span>{genError}</span>
            <button
              type="button"
              onClick={() => setGenError(null)}
              className="p-1 rounded hover:bg-black/5 cursor-pointer"
              aria-label="Dismiss error"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* UPPER HARDWARE PANEL: Glowing Amber Waveform Monitor + Analog VU Meter */}
        <AuditionDeck
          peaks={peaks}
          bucketsPerSecond={PEAK_BUCKETS_PER_SEC}
          totalDurationSec={totalDurationSec}
          currentTimeSec={currentTimeSec}
          isPlaying={isPlaying}
          hasAudio={hasAudio}
          selection={selection}
          loopSelection={loopSelection}
          lines={lines}
          bookmarks={bookmarks}
          activeLineIndex={activeLineIndex}
          isGenerating={genStatus === "generating"}
          genStatusLabel={
            liveStatusNote || `${Math.min(chunks.length, Math.max(1, currentChunkIdx + 1))}/${chunks.length} · ${progressPct}%`
          }
          sessionLabel={sessionBannerLabel}
          darkMode={darkMode}
          canGenerate={canGenerate}
          hasPartialAudio={hasPartialAudio}
          readyChunkCount={readyChunkCount}
          totalChunkCount={chunks.length}
          onTogglePlay={handleTogglePlay}
          onStop={handleStop}
          onSeek={handleSeek}
          onPlaySelectionOnly={handlePlaySelectionOnly}
          onSelectionChange={setSelection}
          onToggleLoopSelection={() => setLoopSelection((v) => !v)}
          onStepLine={handleStepLine}
          onAddBookmark={(t) => void handleAddBookmark(t)}
          onDeleteBookmark={(id) => void handleDeleteBookmark(id)}
          onDownloadFull={handleDownloadFull}
          onDownloadSelection={() => void handleDownloadSelection()}
          onUploadFile={() => fileInputRef.current?.click()}
          onGenerateFresh={() => void runSynthesis("fresh")}
          onResumeGen={() => void runSynthesis("resume")}
          onPauseGen={handlePauseGeneration}
          selectedLineCount={selectedLineIndices.size}
        />

        {/* LOWER HARDWARE MODULE: History View OR Folder-Tabbed Script / Voice Console */}
        {dockMode === "history" ? (
          <HistoryView
            sessions={sessions}
            activeSessionId={sessionId}
            storageSummary={storageSummary}
            onOpenSession={(id) => void openSession(id, true)}
            onDeleteText={(id) => void handleDeleteSessionText(id)}
            onDeleteAudio={(id) => void handleDeleteSessionAudio(id)}
            onDeleteBookmarks={(id) => void handleDeleteSessionBookmarks(id)}
            onDeleteFull={(id) => void handleDeleteSessionFull(id)}
            onClearAll={() => void handleClearAllHistory()}
          />
        ) : (
          <section className="hardware-panel rounded-[22px] overflow-hidden flex flex-col">
            {/* Folder Tabs Row (modeled directly on screenshot's CLEANUP / TONE / EQ tabbed deck!) */}
            <div className="grid grid-cols-3 border-b border-[#dad5c8] dark:border-[#36322c]">
              {(
                [
                  {
                    id: "script" as DeckTab,
                    heading: "SCRIPT & SYNC",
                    tags: ["Bangla", "Live Highlight", "Auto-Save"],
                  },
                  {
                    id: "voice" as DeckTab,
                    heading: "VOICE & ENGINE",
                    tags: [
                      engineMode === "builtin" ? "Built-In Unlimited" : "Gemini Multi-Key",
                      engineMode === "builtin" ? "No API Key" : `${enabledKeyCount} Keys`,
                    ],
                  },
                  {
                    id: "markers" as DeckTab,
                    heading: "MARKERS & EXPORT",
                    tags: [`${bookmarks.length} Pinned`, hasAudio ? "WAV Ready" : "Draft"],
                  },
                ]
              ).map((tab, idx) => {
                const isActive = deckTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setDeckTab(tab.id);
                      if (tab.id === "voice") setDockMode("voice");
                      else setDockMode("script");
                    }}
                    className={`relative text-left px-4 sm:px-5 py-3.5 transition-colors cursor-pointer ${
                      idx > 0 ? "border-l border-[#dad5c8] dark:border-[#36322c]" : ""
                    } ${
                      isActive
                        ? "bg-[#f8f6f2] dark:bg-[#2a2723]"
                        : "bg-[#ebe8e0] dark:bg-[#1e1c19] hover:bg-[#f0ede6] dark:hover:bg-[#24211d]"
                    }`}
                  >
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute top-0 left-0 right-0 h-[3px] bg-gradient-to-r from-[#ff9f2e] to-[#f08214]"
                      />
                    )}
                    <div
                      className={`text-[10.5px] font-semibold tracking-[0.12em] ${
                        isActive
                          ? "text-[#36322b] dark:text-[#f2ede2]"
                          : "text-[#7a7367] dark:text-[#8f8779]"
                      }`}
                    >
                      {tab.heading}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      {tab.tags.map((tag) => (
                        <span
                          key={tag}
                          className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-[5px] capitalize whitespace-nowrap ${
                            isActive
                              ? "amber-tab-tag"
                              : "bg-[#ded9ce] dark:bg-[#312d27] text-[#6d665a] dark:text-[#9c9486]"
                          }`}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Active Folder Tab Body */}
            {deckTab === "script" && (
              <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#ded9cd] dark:divide-[#36322c] min-h-[380px] lg:h-[400px]">
                {/* Left: Bangla Script Input & Upload */}
                <div
                  className={`flex flex-col h-full min-h-0 relative transition-colors ${
                    isDraggingFile ? "bg-[#f8ead0]/50 dark:bg-[#3b2c10]/40" : ""
                  }`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDraggingFile(true);
                  }}
                  onDragLeave={() => setIsDraggingFile(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingFile(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) void loadTextFile(file);
                  }}
                >
                  <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-[#ded9cd] dark:border-[#36322c] shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[11px] font-semibold tracking-[0.11em] text-[#4c463d] dark:text-[#d8d2c5] whitespace-nowrap">
                        BANGLA INPUT
                      </span>
                      {wordCount > 0 && (
                        <span className="text-[11px] font-mono-tabular text-[#80786b] dark:text-[#9c9486] whitespace-nowrap">
                          · {wordCount.toLocaleString()} words
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={handleLoadSample}
                        className="hw-btn px-2.5 py-1 rounded-md text-[10.5px] font-semibold tracking-[0.04em] cursor-pointer whitespace-nowrap"
                      >
                        SAMPLE
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="hw-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[10.5px] font-semibold tracking-[0.04em] cursor-pointer whitespace-nowrap"
                      >
                        <FileUp className="w-3 h-3" />
                        .TXT
                      </button>
                      {scriptText && (
                        <button
                          type="button"
                          onClick={() => handleScriptChange("")}
                          className="hw-btn p-1 rounded-md cursor-pointer"
                          title="Clear input text"
                          aria-label="Clear input text"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex-1 min-h-[220px] p-3 relative">
                    <textarea
                      value={scriptText}
                      onChange={(e) => handleScriptChange(e.target.value)}
                      placeholder="এখানে আপনার দীর্ঘ বাংলা স্ক্রিপ্ট পেস্ট করুন (২৫ মিনিট, ৩০ মিনিট বা ১ ঘণ্টার লেখা), অথবা OPEN FILE বাটনে ক্লিক করে .txt ফাইল আপলোড করুন…"
                      spellCheck={false}
                      className="hw-well w-full h-full resize-none rounded-xl px-4 py-3 font-bangla text-[15.5px] leading-[1.78] text-[#2b2722] dark:text-[#f0ece3] placeholder:text-[#9a9284] focus:outline-none focus:border-[#f08214] script-scroll"
                    />

                    {isDraggingFile && (
                      <div className="absolute inset-4 border-2 border-dashed border-[#f08214] rounded-xl bg-[#faecd0]/92 dark:bg-[#33240a]/92 flex items-center justify-center pointer-events-none">
                        <p className="text-sm font-semibold text-[#543200] dark:text-[#f9d483]">
                          Drop your Bangla .txt, .md, or .srt script
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="px-4 py-1.5 border-t border-[#e0dbd0] dark:border-[#36322c] flex items-center justify-between gap-2 text-[10.5px] font-mono-tabular text-[#7a7367] dark:text-[#9c9486] shrink-0">
                    <span>
                      {scriptText.length.toLocaleString()} chars · Est. {formatShortTime(estDurationSec)} · {chunks.length} chunks
                    </span>
                    <span className="text-[#c96200] dark:text-[#f7a842] font-semibold">AUTO-SAVED</span>
                  </div>
                </div>

                {/* Right: Synchronized Reading Script */}
                <SyncedScriptPane
                  lines={lines}
                  chunks={chunks}
                  hasText={scriptText.trim().length > 0}
                  hasAudio={hasAudio}
                  activeLineIndex={activeLineIndex}
                  selection={selection}
                  selectedLineIndices={selectedLineIndices}
                  autoScroll={autoScroll}
                  onToggleAutoScroll={() => setAutoScroll((v) => !v)}
                  onJumpToLine={handleJumpToLine}
                  onSelectLineRange={handleSelectLineRange}
                  onClearSelection={() => setSelection(null)}
                />
              </div>
            )}

            {deckTab === "voice" && (
              <div className="p-6 space-y-6">
                {/* 2-Mode Engine Selector Banner */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => handleEngineModeChange("builtin")}
                    className={`text-left rounded-xl px-4 py-3.5 transition-all cursor-pointer border ${
                      engineMode === "builtin"
                        ? "bg-[#faecc7]/70 dark:bg-[#3f2e10] border-[#e5a234] shadow-sm"
                        : "hw-well opacity-80 hover:opacity-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold tracking-[0.06em] text-[#2c2924] dark:text-[#f2ede2]">
                        MODE 1 · BUILT-IN UNLIMITED (DEFAULT)
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[9.5px] font-semibold tracking-[0.08em] ${
                          engineMode === "builtin" ? "hw-on-switch" : "hw-off-switch"
                        }`}
                      >
                        {engineMode === "builtin" ? "ACTIVE" : "SELECT"}
                      </span>
                    </div>
                    <p className="text-xs text-[#60594e] dark:text-[#b8b0a1] mt-1">
                      Unlimited 30m–1h+ Bangla scripts with zero API key needed. Includes warm studio tone shaping and natural breath pauses so it sounds smooth and human-like.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleEngineModeChange("gemini")}
                    className={`text-left rounded-xl px-4 py-3.5 transition-all cursor-pointer border ${
                      engineMode === "gemini"
                        ? "bg-[#faecc7]/70 dark:bg-[#3f2e10] border-[#e5a234] shadow-sm"
                        : "hw-well opacity-80 hover:opacity-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold tracking-[0.06em] text-[#2c2924] dark:text-[#f2ede2]">
                        MODE 2 · GEMINI MULTI-KEY API
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[9.5px] font-semibold tracking-[0.08em] ${
                          engineMode === "gemini" ? "hw-on-switch" : "hw-off-switch"
                        }`}
                      >
                        {engineMode === "gemini" ? "ACTIVE" : "SELECT"}
                      </span>
                    </div>
                    <p className="text-xs text-[#60594e] dark:text-[#b8b0a1] mt-1">
                      Highest expressive human narration quality. Add multiple Gemini API keys stored only in your browser to rotate automatically and bypass rate limits.
                    </p>
                  </button>
                </div>

                {/* Analog Hardware Rotary Knobs Row */}
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6 items-center pb-6 border-b border-[#ded9cd] dark:border-[#36322c]">
                  {/* SPEED */}
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setPlaybackRate(1)}
                      className={`w-9 h-7 rounded-md text-[10px] font-semibold tracking-[0.06em] shrink-0 cursor-pointer ${
                        playbackRate !== 1 ? "hw-on-switch" : "hw-off-switch"
                      }`}
                      title="Click to reset playback speed to 1.0x"
                    >
                      {playbackRate !== 1 ? "ON" : "1×"}
                    </button>
                    <RotaryKnob
                      label="SPEED"
                      valueText={`${playbackRate.toFixed(2)}×`}
                      min={0.75}
                      max={2.0}
                      step={0.05}
                      value={playbackRate}
                      onChange={setPlaybackRate}
                    />
                  </div>

                  {/* VOLUME */}
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setIsMuted((v) => !v)}
                      className={`w-9 h-7 rounded-md text-[10px] font-semibold tracking-[0.06em] shrink-0 cursor-pointer ${
                        !isMuted ? "hw-on-switch" : "hw-off-switch"
                      }`}
                      title="Toggle audio mute"
                    >
                      {!isMuted ? "ON" : "OFF"}
                    </button>
                    <RotaryKnob
                      label="VOLUME"
                      valueText={`${Math.round(volume * 100)}%`}
                      min={0}
                      max={1}
                      step={0.05}
                      value={volume}
                      enabled={!isMuted}
                      onChange={(next) => {
                        setVolume(next);
                        if (next > 0 && isMuted) setIsMuted(false);
                      }}
                    />
                  </div>

                  {/* VOCAL WARMTH (Mode 1) or LINE PAUSE (both) */}
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        const next = !naturalGapsEnabled;
                        setNaturalGapsEnabled(next);
                        applyPauseKnobs(sentenceGapSec, paragraphGapSec, next);
                      }}
                      className={`w-9 h-7 rounded-md text-[10px] font-semibold tracking-[0.06em] shrink-0 cursor-pointer ${
                        naturalGapsEnabled ? "hw-on-switch" : "hw-off-switch"
                      }`}
                      title="Toggle natural breath pauses between stitched chunks"
                    >
                      {naturalGapsEnabled ? "ON" : "OFF"}
                    </button>
                    <RotaryKnob
                      label="LINE PAUSE"
                      valueText={`${sentenceGapSec.toFixed(2)}s`}
                      min={0.05}
                      max={0.6}
                      step={0.05}
                      value={sentenceGapSec}
                      enabled={naturalGapsEnabled}
                      onChange={(next) => {
                        setSentenceGapSec(next);
                        applyPauseKnobs(next, paragraphGapSec, naturalGapsEnabled);
                      }}
                    />
                  </div>

                  {/* WARMTH DSP (Mode 1) or PARA PAUSE */}
                  {engineMode === "builtin" ? (
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setVocalWarmth((v) => (v > 0 ? 0 : 0.55))}
                        className={`w-9 h-7 rounded-md text-[10px] font-semibold tracking-[0.06em] shrink-0 cursor-pointer ${
                          vocalWarmth > 0 ? "hw-on-switch" : "hw-off-switch"
                        }`}
                        title="Toggle warm vocal smoothing on Built-In Bangla voice"
                      >
                        {vocalWarmth > 0 ? "ON" : "OFF"}
                      </button>
                      <RotaryKnob
                        label="WARMTH"
                        valueText={`${Math.round(vocalWarmth * 100)}%`}
                        min={0}
                        max={1}
                        step={0.05}
                        value={vocalWarmth}
                        enabled={vocalWarmth > 0}
                        onChange={setVocalWarmth}
                      />
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          const next = !naturalGapsEnabled;
                          setNaturalGapsEnabled(next);
                          applyPauseKnobs(sentenceGapSec, paragraphGapSec, next);
                        }}
                        className={`w-9 h-7 rounded-md text-[10px] font-semibold tracking-[0.06em] shrink-0 cursor-pointer ${
                          naturalGapsEnabled ? "hw-on-switch" : "hw-off-switch"
                        }`}
                        title="Toggle longer pauses between paragraphs"
                      >
                        {naturalGapsEnabled ? "ON" : "OFF"}
                      </button>
                      <RotaryKnob
                        label="PARA PAUSE"
                        valueText={`${paragraphGapSec.toFixed(2)}s`}
                        min={0.15}
                        max={1.2}
                        step={0.05}
                        value={paragraphGapSec}
                        enabled={naturalGapsEnabled}
                        onChange={(next) => {
                          setParagraphGapSec(next);
                          applyPauseKnobs(sentenceGapSec, next, naturalGapsEnabled);
                        }}
                      />
                    </div>
                  )}
                </div>

                {/* Mode-Specific Controls */}
                {engineMode === "builtin" ? (
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div className="flex flex-wrap items-end gap-4">
                      <div>
                        <label className="block text-[10.5px] font-semibold tracking-[0.1em] text-[#6d665a] dark:text-[#a69e90] mb-1.5">
                          BANGLA ACCENT
                        </label>
                        <select
                          value={language}
                          onChange={(e) => {
                            const next = e.target.value as BanglaLocale;
                            setLanguage(next);
                            void persistSessionSnapshot({ language: next });
                          }}
                          disabled={genStatus === "generating"}
                          className="hw-well h-10 rounded-lg px-3 text-xs font-medium text-[#2c2924] dark:text-[#ede9e0] focus:outline-none focus:border-[#f08214] cursor-pointer"
                        >
                          <option value="bn-BD">Bangla (Bangladesh)</option>
                          <option value="bn-IN">Bangla (India)</option>
                        </select>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handlePreviewVoice()}
                        className={`h-10 px-4 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] whitespace-nowrap shrink-0 cursor-pointer ${
                          isPreviewingVoice ? "hw-on-switch" : "hw-btn-amber"
                        }`}
                      >
                        {isPreviewingVoice ? (
                          <Square className="w-3 h-3 fill-current" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                        {isPreviewingVoice ? "STOP PREVIEW" : "TEST BUILT-IN VOICE"}
                      </button>
                    </div>

                    <p className="text-xs text-[#6e675b] dark:text-[#a69e90] max-w-md">
                      Built-In mode runs with no API key and no quota limits. It automatically splits long 25–60 minute scripts at Bangla sentence pauses, warms the vocal tone, and stitches them into one smooth track.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-5">
                    <ApiKeyVault
                      apiKeys={userApiKeys}
                      runtimeMap={keyRuntimeMap}
                      pacingDelaySec={pacingDelaySec}
                      onPacingDelayChange={(sec) => {
                        setPacingDelaySec(sec);
                        saveApiPacingSec(sec);
                      }}
                      onAddKeys={handleAddApiKeys}
                      onToggleKey={handleToggleApiKey}
                      onDeleteKey={handleDeleteApiKey}
                      onClearAllKeys={handleClearAllApiKeys}
                    />

                    {/* Gemini Voice Persona, Locale, Narration Style & Preview */}
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
                      <div>
                        <label className="block text-[10.5px] font-semibold tracking-[0.1em] text-[#6d665a] dark:text-[#a69e90] mb-1.5">
                          BANGLA ACCENT
                        </label>
                        <select
                          value={language}
                          onChange={(e) => {
                            const next = e.target.value as BanglaLocale;
                            setLanguage(next);
                            void persistSessionSnapshot({ language: next });
                          }}
                          disabled={genStatus === "generating"}
                          className="hw-well w-full h-10 rounded-lg px-3 text-xs font-medium text-[#2c2924] dark:text-[#ede9e0] focus:outline-none focus:border-[#f08214] cursor-pointer"
                        >
                          <option value="bn-BD">Bangla (Bangladesh)</option>
                          <option value="bn-IN">Bangla (India)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-semibold tracking-[0.1em] text-[#6d665a] dark:text-[#a69e90] mb-1.5">
                          NARRATOR VOICE
                        </label>
                        <select
                          value={voice}
                          onChange={(e) => {
                            const next = e.target.value;
                            setVoice(next);
                            void persistSessionSnapshot({ voice: next });
                          }}
                          disabled={genStatus === "generating"}
                          className="hw-well w-full h-10 rounded-lg px-3 text-xs font-medium text-[#2c2924] dark:text-[#ede9e0] focus:outline-none focus:border-[#f08214] cursor-pointer"
                        >
                          {VOICE_OPTIONS.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.label} — {v.gender} ({v.tone})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-semibold tracking-[0.1em] text-[#6d665a] dark:text-[#a69e90] mb-1.5">
                          DELIVERY STYLE
                        </label>
                        <select
                          value={style}
                          onChange={(e) => {
                            const next = e.target.value as NarrationStyleId;
                            setStyle(next);
                            void persistSessionSnapshot({ style: next });
                          }}
                          disabled={genStatus === "generating"}
                          className="hw-well w-full h-10 rounded-lg px-3 text-xs font-medium text-[#2c2924] dark:text-[#ede9e0] focus:outline-none focus:border-[#f08214] cursor-pointer"
                        >
                          {NARRATION_STYLES.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="flex-1 min-w-0">
                          <label className="block text-[10.5px] font-semibold tracking-[0.1em] text-[#6d665a] dark:text-[#a69e90] mb-1.5">
                            ENGINE
                          </label>
                          <select
                            value={model}
                            onChange={(e) => {
                              const next = e.target.value as TtsModelId;
                              setModel(next);
                              void persistSessionSnapshot({ model: next });
                            }}
                            disabled={genStatus === "generating"}
                            className="hw-well w-full h-10 rounded-lg px-3 text-xs font-medium text-[#2c2924] dark:text-[#ede9e0] focus:outline-none focus:border-[#f08214] cursor-pointer"
                          >
                            <option value="gemini-3.8-flash-lite-tts">Natural Fast (30–60m)</option>
                            <option value="gemini-3.8-flash-tts">Studio Expressive</option>
                          </select>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handlePreviewVoice()}
                          className={`h-10 px-3.5 mt-5 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] whitespace-nowrap shrink-0 cursor-pointer ${
                            isPreviewingVoice ? "hw-on-switch" : "hw-btn-amber"
                          }`}
                        >
                          {isPreviewingVoice ? (
                            <Square className="w-3 h-3 fill-current" />
                          ) : (
                            <Volume2 className="w-3.5 h-3.5" />
                          )}
                          {isPreviewingVoice ? "STOP" : "TEST"}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {engineMode === "gemini" && style === "custom" && (
                  <div>
                    <label
                      htmlFor="custom-direction"
                      className="block text-[10.5px] font-semibold tracking-[0.1em] text-[#6d665a] dark:text-[#a69e90] mb-1.5"
                    >
                      CUSTOM VOICE DIRECTION
                    </label>
                    <input
                      id="custom-direction"
                      type="text"
                      value={customStyle}
                      onChange={(e) => setCustomStyle(e.target.value)}
                      onBlur={() => void persistSessionSnapshot({ customStyle })}
                      placeholder="e.g. Warm elderly storyteller, relaxed human pacing, thoughtful pauses before key lines…"
                      className="hw-well w-full h-10 rounded-lg px-3.5 text-xs text-[#2c2924] dark:text-[#ede9e0] placeholder:text-[#9a9284] focus:outline-none focus:border-[#f08214]"
                    />
                  </div>
                )}
              </div>
            )}

            {deckTab === "markers" && (
              <div className="p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#2c2924] dark:text-[#f0ece3]">
                      Pinned Cue Markers &amp; Audio Export
                    </h3>
                    <p className="text-xs text-[#706a5f] dark:text-[#a69e90] mt-0.5">
                      Mark key chapters in a 1-hour script so you can jump back in one click, or download the master track or highlighted selection.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleAddBookmark(currentTimeSec)}
                      disabled={!hasAudio}
                      className="hw-btn-amber h-9 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                    >
                      <BookmarkIcon className="w-3.5 h-3.5" />
                      PIN {formatShortTime(currentTimeSec)}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadFull}
                      disabled={!hasAudio}
                      className="hw-btn h-9 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      EXPORT FULL WAV
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDownloadSelection()}
                      disabled={!selection || !hasAudio}
                      className="hw-btn h-9 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      EXPORT SELECTION
                    </button>
                  </div>
                </div>

                {bookmarks.length === 0 ? (
                  <div className="hw-well rounded-xl py-10 px-6 text-center">
                    <p className="text-xs text-[#7a7367] dark:text-[#9c9486]">
                      No markers pinned for this session yet. Play the audio and press{" "}
                      <span className="font-mono-tabular font-semibold text-[#c96200] dark:text-[#f7a842]">
                        B
                      </span>{" "}
                      or click Pin above.
                    </p>
                  </div>
                ) : (
                  <div className="hw-well rounded-xl divide-y divide-[#e2ddd1] dark:divide-[#302c26]">
                    {bookmarks
                      .slice()
                      .sort((a, b) => a.timeSec - b.timeSec)
                      .map((bm) => (
                        <div
                          key={bm.id}
                          className="flex items-center justify-between gap-3 px-4 py-2.5"
                        >
                          <button
                            type="button"
                            onClick={() => handleSeek(bm.timeSec)}
                            className="flex items-center gap-3 text-left min-w-0 flex-1 cursor-pointer group"
                          >
                            <span className="font-mono-tabular text-xs font-semibold text-[#c96200] dark:text-[#f7a842] shrink-0">
                              {formatShortTime(bm.timeSec)}
                            </span>
                            <span className="font-bangla text-sm text-[#2e2a24] dark:text-[#ede9e0] group-hover:text-[#c96200] truncate">
                              {bm.label}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteBookmark(bm.id)}
                            className="hw-btn p-1.5 rounded-md text-rose-700 dark:text-rose-400 cursor-pointer"
                            aria-label="Delete marker"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>

      {/* BOTTOM PHYSICAL MODE SWITCHER DOCK (exact silhouette from reference screenshot!) */}
      <footer className="fixed bottom-0 left-0 right-0 z-30 bg-[#dedad1]/92 dark:bg-[#191816]/92 backdrop-blur-sm border-t border-[#cdc7ba] dark:border-[#2e2a24] py-2.5 px-4 sm:px-6">
        <div className="max-w-[1280px] mx-auto flex items-center justify-between gap-3">
          <div className="hidden sm:block text-[10.5px] font-mono-tabular text-[#7a7367] dark:text-[#9c9486] whitespace-nowrap">
            {sessions.length} saved · {hasAudio ? formatShortTime(totalDurationSec) : "0:00"}
          </div>

          <div className="hw-dock rounded-xl p-1 inline-flex items-center gap-1 mx-auto sm:mx-0">
            {(
              [
                { id: "script" as DockMode, label: "SCRIPT", Icon: FileText },
                { id: "voice" as DockMode, label: "VOICE", Icon: Sliders },
                { id: "history" as DockMode, label: "HISTORY", Icon: History },
              ]
            ).map(({ id, label, Icon }) => {
              const active = dockMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => selectDockMode(id)}
                  className={`relative h-9 px-5 sm:px-7 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.1em] transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? "hw-btn text-[#2b2722] dark:text-[#f2ede2]"
                      : "text-[#6d665a] dark:text-[#9c9486] hover:text-[#2b2722] dark:hover:text-white"
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 ${active ? "text-[#f08214]" : ""}`} />
                  {label}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-1 left-1/2 -translate-x-1/2 w-5 h-[2.5px] rounded-full bg-[#f08214]"
                    />
                  )}
                </button>
              );
            })}
          </div>

          <div className="hidden sm:flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                void persistSessionSnapshot();
                showToast("Session saved to history");
              }}
              className="hw-btn h-9 px-3.5 rounded-lg text-[10.5px] font-semibold tracking-[0.09em] cursor-pointer whitespace-nowrap"
            >
              SAVE SESSION
            </button>
            <button
              type="button"
              onClick={handleNewSession}
              className="hw-btn h-9 px-3.5 rounded-lg text-[10.5px] font-semibold tracking-[0.09em] cursor-pointer whitespace-nowrap"
            >
              NEW
            </button>
          </div>
        </div>
      </footer>

      {/* Subtle Toast Notification */}
      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg hw-btn-amber text-xs font-semibold shadow-lg pointer-events-none"
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}
