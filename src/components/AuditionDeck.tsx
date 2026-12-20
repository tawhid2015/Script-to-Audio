import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark as BookmarkIcon,
  Download,
  FileUp,
  Loader2,
  Maximize2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  RotateCw,
  Scissors,
  SkipBack,
  SkipForward,
  Square,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { Bookmark, ScriptLine, TimeSelection } from "../types";
import { PEAK_BUCKETS_PER_SEC } from "../lib/constants";
import { formatShortTime, formatTimecode } from "../lib/banglaChunker";
import { VuMeter } from "./VuMeter";

interface AuditionDeckProps {
  peaks: number[];
  bucketsPerSecond?: number;
  totalDurationSec: number;
  currentTimeSec: number;
  isPlaying: boolean;
  hasAudio: boolean;
  selection: TimeSelection | null;
  loopSelection: boolean;
  lines: ScriptLine[];
  bookmarks: Bookmark[];
  activeLineIndex: number;
  isGenerating: boolean;
  genStatusLabel?: string;
  sessionLabel: string;
  darkMode: boolean;
  canGenerate: boolean;
  hasPartialAudio: boolean;
  readyChunkCount: number;
  totalChunkCount: number;
  onTogglePlay: () => void;
  onStop: () => void;
  onSeek: (timeSec: number) => void;
  onPlaySelectionOnly: () => void;
  onSelectionChange: (sel: TimeSelection | null) => void;
  onToggleLoopSelection: () => void;
  onStepLine: (dir: -1 | 1) => void;
  onAddBookmark: (timeSec: number) => void;
  onDeleteBookmark: (id: string) => void;
  onDownloadFull: () => void;
  onDownloadSelection: () => void;
  onUploadFile: () => void;
  onGenerateFresh: () => void;
  onResumeGen: () => void;
  onPauseGen: () => void;
  selectedLineCount: number;
}

type DragMode =
  | null
  | { type: "select"; anchorSec: number; startX: number; moved: boolean }
  | { type: "trim-start" }
  | { type: "trim-end" }
  | { type: "ruler-seek" }
  | { type: "overview-pan"; grabOffsetSec: number };

const RULER_STEPS = [
  0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800,
];

function chooseRulerStep(viewDurationSec: number, widthPx: number): number {
  const minPxPerMajor = 74;
  const maxMajors = Math.max(2, Math.floor(widthPx / minPxPerMajor));
  const rawStep = viewDurationSec / maxMajors;
  for (const step of RULER_STEPS) {
    if (step >= rawStep) return step;
  }
  return 1800;
}

function formatRulerLabel(sec: number, showTenths: boolean): string {
  const s = Math.max(0, sec);
  if (showTenths && s < 600) {
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${mins}:${rem.toFixed(1).padStart(4, "0")}`;
  }
  return formatShortTime(s);
}

export const AuditionDeck: React.FC<AuditionDeckProps> = ({
  peaks,
  bucketsPerSecond = PEAK_BUCKETS_PER_SEC,
  totalDurationSec,
  currentTimeSec,
  isPlaying,
  hasAudio,
  selection,
  loopSelection,
  lines,
  bookmarks,
  activeLineIndex,
  isGenerating,
  genStatusLabel,
  sessionLabel,
  darkMode,
  canGenerate,
  hasPartialAudio,
  readyChunkCount,
  totalChunkCount,
  onTogglePlay,
  onStop,
  onSeek,
  onPlaySelectionOnly,
  onSelectionChange,
  onToggleLoopSelection,
  onStepLine,
  onAddBookmark,
  onDeleteBookmark,
  onDownloadFull,
  onDownloadSelection,
  onUploadFile,
  onGenerateFresh,
  onResumeGen,
  onPauseGen,
  selectedLineCount,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const overviewCanvasRef = useRef<HTMLCanvasElement>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement>(null);

  const [canvasWidth, setCanvasWidth] = useState(720);
  const [viewStartSec, setViewStartSec] = useState(0);
  const [viewDurationSec, setViewDurationSec] = useState(60);
  const [dragMode, setDragMode] = useState<DragMode>(null);
  const [hoverTimeSec, setHoverTimeSec] = useState<number | null>(null);
  const [showMarkersPop, setShowMarkersPop] = useState(false);

  const effectiveTotal = Math.max(totalDurationSec, peaks.length / (2 * bucketsPerSecond), 0.1);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      setCanvasWidth(Math.max(260, el.clientWidth));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const prevTotalRef = useRef(0);
  useEffect(() => {
    if (effectiveTotal <= 0.2) return;
    const prev = prevTotalRef.current;
    prevTotalRef.current = effectiveTotal;

    const wasAtFullView = prev === 0 || viewDurationSec >= prev * 0.96;
    if (wasAtFullView || viewDurationSec > effectiveTotal) {
      setViewStartSec(0);
      setViewDurationSec(effectiveTotal);
    } else if (viewStartSec + viewDurationSec > effectiveTotal) {
      setViewStartSec(Math.max(0, effectiveTotal - viewDurationSec));
    }
  }, [effectiveTotal, viewDurationSec, viewStartSec]);

  // Follow playhead gently when zoomed in
  useEffect(() => {
    if (!isPlaying || dragMode) return;
    if (viewDurationSec >= effectiveTotal * 0.99) return;
    const viewEnd = viewStartSec + viewDurationSec;
    if (currentTimeSec > viewEnd - viewDurationSec * 0.08 || currentTimeSec < viewStartSec) {
      const targetStart = currentTimeSec - viewDurationSec * 0.15;
      setViewStartSec(Math.max(0, Math.min(effectiveTotal - viewDurationSec, targetStart)));
    }
  }, [currentTimeSec, isPlaying, dragMode, viewStartSec, viewDurationSec, effectiveTotal]);

  const clampView = useCallback(
    (start: number, dur: number) => {
      const clampedDur = Math.max(Math.min(1.5, effectiveTotal), Math.min(effectiveTotal, dur));
      const clampedStart = Math.max(0, Math.min(effectiveTotal - clampedDur, start));
      return { start: clampedStart, dur: clampedDur };
    },
    [effectiveTotal]
  );

  const zoomBy = useCallback(
    (factor: number, anchorSec?: number) => {
      const center =
        anchorSec !== undefined
          ? anchorSec
          : currentTimeSec >= viewStartSec && currentTimeSec <= viewStartSec + viewDurationSec
            ? currentTimeSec
            : viewStartSec + viewDurationSec / 2;
      const ratio = (center - viewStartSec) / viewDurationSec;
      const nextDur = viewDurationSec * factor;
      const { start, dur } = clampView(center - ratio * nextDur, nextDur);
      setViewStartSec(start);
      setViewDurationSec(dur);
    },
    [clampView, currentTimeSec, viewDurationSec, viewStartSec]
  );

  const zoomToFit = useCallback(() => {
    setViewStartSec(0);
    setViewDurationSec(effectiveTotal);
  }, [effectiveTotal]);

  const xToTime = useCallback(
    (clientX: number, rect: DOMRect) => {
      const rel = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return viewStartSec + rel * viewDurationSec;
    },
    [viewStartSec, viewDurationSec]
  );

  const timeToX = useCallback(
    (t: number, width: number) => ((t - viewStartSec) / viewDurationSec) * width,
    [viewStartSec, viewDurationSec]
  );

  // Draw Overview Minimap Bar (compact strip along top of the amber screen)
  useEffect(() => {
    const canvas = overviewCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvasWidth;
    const h = 18;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = darkMode ? "rgba(0,0,0,0.34)" : "rgba(92,58,8,0.14)";
    ctx.fillRect(0, 0, w, h);

    const midY = h / 2;
    const totalBuckets = peaks.length / 2;
    if (totalBuckets > 0 && hasAudio) {
      ctx.fillStyle = darkMode ? "rgba(245, 198, 92, 0.52)" : "rgba(92, 62, 16, 0.55)";
      for (let x = 0; x < w; x++) {
        const t0 = (x / w) * effectiveTotal;
        const t1 = ((x + 1) / w) * effectiveTotal;
        const b0 = Math.max(0, Math.floor(t0 * bucketsPerSecond));
        const b1 = Math.min(totalBuckets - 1, Math.ceil(t1 * bucketsPerSecond));
        if (b0 >= totalBuckets) break;
        let minV = 0;
        let maxV = 0;
        for (let b = b0; b <= b1; b++) {
          const lo = peaks[b * 2];
          const hi = peaks[b * 2 + 1];
          if (lo < minV) minV = lo;
          if (hi > maxV) maxV = hi;
        }
        const top = midY - maxV * (h * 0.44);
        const bot = midY - minV * (h * 0.44);
        ctx.fillRect(x, top, 1, Math.max(1, bot - top));
      }
    }

    if (selection) {
      const sx = (selection.startSec / effectiveTotal) * w;
      const ex = (selection.endSec / effectiveTotal) * w;
      ctx.fillStyle = "rgba(212, 85, 0, 0.42)";
      ctx.fillRect(sx, 0, Math.max(2, ex - sx), h);
    }

    const vx = (viewStartSec / effectiveTotal) * w;
    const vw = Math.max(14, (viewDurationSec / effectiveTotal) * w);
    ctx.strokeStyle = darkMode ? "#f9cf72" : "#3a2505";
    ctx.lineWidth = 1.25;
    ctx.strokeRect(vx + 0.5, 0.5, vw - 1, h - 1);

    if (hasAudio) {
      const px = (currentTimeSec / effectiveTotal) * w;
      ctx.fillStyle = "#c92a2a";
      ctx.fillRect(px - 0.75, 0, 1.5, h);
    }
  }, [
    peaks,
    bucketsPerSecond,
    canvasWidth,
    effectiveTotal,
    viewStartSec,
    viewDurationSec,
    currentTimeSec,
    selection,
    hasAudio,
    darkMode,
  ]);

  // Draw Main Glowing Amber Phosphor Waveform Screen
  useEffect(() => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvasWidth;
    const h = 148;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Millimeter graph paper / oscilloscope grid lines
    const gridColor = darkMode ? "rgba(245, 198, 92, 0.08)" : "rgba(102, 68, 12, 0.11)";
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    const waveTop = 20;
    const waveBot = h - 18;
    const waveH = waveBot - waveTop;
    const midY = waveTop + waveH / 2;
    const maxAmpH = waveH * 0.45;

    // Fine horizontal grid lines
    const hStep = waveH / 8;
    for (let i = 0; i <= 8; i++) {
      const y = Math.round(waveTop + i * hStep) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Fine vertical grid lines
    const vCount = Math.max(12, Math.floor(w / 28));
    for (let i = 1; i < vCount; i++) {
      const x = Math.round((i / vCount) * w) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, waveTop);
      ctx.lineTo(x, waveBot);
      ctx.stroke();
    }

    // Active line soft band when zoomed in
    if (hasAudio && activeLineIndex >= 0 && lines[activeLineIndex]) {
      const line = lines[activeLineIndex];
      const lx0 = timeToX(line.startTime, w);
      const lx1 = timeToX(line.endTime, w);
      if (lx1 > 0 && lx0 < w) {
        ctx.fillStyle = darkMode ? "rgba(245, 186, 66, 0.1)" : "rgba(255, 250, 224, 0.25)";
        ctx.fillRect(Math.max(0, lx0), waveTop, Math.min(w, lx1) - Math.max(0, lx0), waveH);
      }
    }

    // Selection overlay BEFORE waveform bars
    if (selection) {
      const sx = timeToX(selection.startSec, w);
      const ex = timeToX(selection.endSec, w);
      if (ex > 0 && sx < w) {
        const rx = Math.max(0, sx);
        const rw = Math.min(w, ex) - rx;
        ctx.fillStyle = darkMode ? "rgba(245, 130, 32, 0.28)" : "rgba(212, 85, 0, 0.2)";
        ctx.fillRect(rx, waveTop, Math.max(2, rw), waveH);
      }
    }

    // Center zero line
    ctx.strokeStyle = darkMode ? "rgba(245, 198, 92, 0.25)" : "rgba(84, 52, 6, 0.26)";
    ctx.beginPath();
    ctx.moveTo(0, Math.round(midY) + 0.5);
    ctx.lineTo(w, Math.round(midY) + 0.5);
    ctx.stroke();

    // Waveform peaks (espresso-olive on sunlit amber, glowing warm gold on dark amber!)
    const totalBuckets = peaks.length / 2;
    if (totalBuckets > 0 && hasAudio) {
      for (let x = 0; x < w; x++) {
        const t0 = viewStartSec + (x / w) * viewDurationSec;
        const t1 = viewStartSec + ((x + 1) / w) * viewDurationSec;
        const b0 = Math.max(0, Math.floor(t0 * bucketsPerSecond));
        const b1 = Math.min(totalBuckets - 1, Math.ceil(t1 * bucketsPerSecond));
        if (b0 >= totalBuckets || t1 < 0) continue;

        let minV = 0;
        let maxV = 0;
        for (let b = b0; b <= b1; b++) {
          const lo = peaks[b * 2];
          const hi = peaks[b * 2 + 1];
          if (lo < minV) minV = lo;
          if (hi > maxV) maxV = hi;
        }

        const inSelection =
          selection && t1 >= selection.startSec && t0 <= selection.endSec;

        const top = midY - maxV * maxAmpH;
        const bot = midY - minV * maxAmpH;
        const barH = Math.max(1.5, bot - top);

        if (inSelection) {
          ctx.fillStyle = darkMode ? "#ff9d2e" : "#a83800";
        } else if (t0 <= currentTimeSec) {
          ctx.fillStyle = darkMode ? "#ffd06b" : "#442c08";
        } else {
          ctx.fillStyle = darkMode ? "#b5842e" : "#775924";
        }
        ctx.fillRect(x, top, 1, barH);
      }
    } else {
      ctx.font = '500 12px "IBM Plex Mono", monospace';
      ctx.fillStyle = darkMode ? "rgba(245, 206, 120, 0.72)" : "rgba(68, 44, 8, 0.72)";
      ctx.textAlign = "center";
      ctx.fillText(
        isGenerating
          ? "SYNTHESIZING BANGLA VOICE · WAVEFORM APPEARS LIVE"
          : "LOAD OR PASTE BANGLA SCRIPT · PRESS GENERATE AUDIO",
        w / 2,
        midY + 4
      );
      ctx.textAlign = "left";
    }

    // Sentence boundary subtle ticks along bottom of waveform area
    if (hasAudio && viewDurationSec <= 420 && lines.length > 0) {
      ctx.strokeStyle = darkMode ? "rgba(255, 214, 120, 0.35)" : "rgba(68, 44, 8, 0.3)";
      for (const line of lines) {
        if (line.startTime < viewStartSec || line.startTime > viewStartSec + viewDurationSec) continue;
        const x = Math.round(timeToX(line.startTime, w)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, waveBot - 6);
        ctx.lineTo(x, waveBot);
        ctx.stroke();
      }
    }

    // Top inner CRT status strip (matching screenshot: session label left, timecode right)
    ctx.font = '600 10.5px "IBM Plex Mono", monospace';
    ctx.fillStyle = darkMode ? "#f5cf78" : "#3a2505";
    const leftTitle = (sessionLabel || "BANGLA · READY").slice(0, 42).toUpperCase();
    ctx.fillText(leftTitle, 10, 13);

    const timeLabel = `${formatTimecode(currentTimeSec, false).replace(/^00:/, "")} / ${formatTimecode(totalDurationSec, false).replace(/^00:/, "")}`;
    ctx.textAlign = "right";
    ctx.fillText(timeLabel, w - 10, 13);
    ctx.textAlign = "left";

    // Left dB reference markings
    ctx.font = '500 9px "IBM Plex Mono", monospace';
    ctx.fillStyle = darkMode ? "rgba(245, 206, 120, 0.6)" : "rgba(62, 40, 6, 0.65)";
    ctx.fillText("0 dB", 8, waveTop + 10);
    ctx.fillText("-6 dB", 8, midY - maxAmpH * 0.5 + 3);
    ctx.fillText("-6 dB", 8, midY + maxAmpH * 0.5 + 3);
    ctx.fillText("0 dB", 8, waveBot - 3);

    // Bottom time ruler ticks & labels
    const majorStep = chooseRulerStep(viewDurationSec, w);
    const showTenths = majorStep < 2;
    const firstMajor = Math.floor(viewStartSec / majorStep) * majorStep;
    const viewEnd = viewStartSec + viewDurationSec;
    ctx.font = '500 9.5px "IBM Plex Mono", monospace';
    ctx.fillStyle = darkMode ? "rgba(245, 206, 120, 0.72)" : "rgba(58, 37, 5, 0.78)";
    ctx.strokeStyle = darkMode ? "rgba(245, 206, 120, 0.35)" : "rgba(58, 37, 5, 0.35)";

    for (let t = firstMajor; t <= viewEnd + majorStep; t += majorStep) {
      if (t < 0) continue;
      const x = timeToX(t, w);
      if (x < 4 || x > w - 18) continue;
      const rx = Math.round(x) + 0.5;
      ctx.beginPath();
      ctx.moveTo(rx, waveBot);
      ctx.lineTo(rx, waveBot + 4);
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.fillText(formatRulerLabel(t, showTenths), rx, h - 4);
    }
    ctx.textAlign = "left";

    // Selection trim handles
    if (selection) {
      const sx = timeToX(selection.startSec, w);
      const ex = timeToX(selection.endSec, w);
      ctx.fillStyle = darkMode ? "#ff922b" : "#b83b00";
      if (sx >= -2 && sx <= w + 2) {
        ctx.fillRect(sx - 1, waveTop, 2, waveH);
        ctx.fillRect(sx, waveTop, 7, 9);
      }
      if (ex >= -2 && ex <= w + 2) {
        ctx.fillRect(ex - 1, waveTop, 2, waveH);
        ctx.fillRect(ex - 7, waveTop, 7, 9);
      }
    }

    // Bookmark flags
    for (const bm of bookmarks) {
      if (bm.timeSec < viewStartSec || bm.timeSec > viewEnd) continue;
      const bx = timeToX(bm.timeSec, w);
      ctx.strokeStyle = "#b92b1d";
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(bx, waveTop);
      ctx.lineTo(bx, waveBot);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#b92b1d";
      ctx.beginPath();
      ctx.moveTo(bx, waveTop + 6);
      ctx.lineTo(bx - 4, waveTop);
      ctx.lineTo(bx + 4, waveTop);
      ctx.closePath();
      ctx.fill();
    }

    // Hover hairline
    if (hoverTimeSec !== null && hasAudio) {
      const hx = timeToX(hoverTimeSec, w);
      if (hx >= 0 && hx <= w) {
        ctx.strokeStyle = darkMode ? "rgba(255,255,255,0.22)" : "rgba(44,24,0,0.22)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(hx) + 0.5, waveTop);
        ctx.lineTo(Math.round(hx) + 0.5, waveBot);
        ctx.stroke();
      }
    }

    // Crisp vermilion Playhead
    if (hasAudio && currentTimeSec >= viewStartSec && currentTimeSec <= viewEnd) {
      const px = timeToX(currentTimeSec, w);
      ctx.fillStyle = "#c92a2a";
      ctx.fillRect(px - 0.9, waveTop - 2, 1.8, waveH + 4);
      ctx.beginPath();
      ctx.moveTo(px, waveTop + 5);
      ctx.lineTo(px - 4.5, waveTop - 2);
      ctx.lineTo(px + 4.5, waveTop - 2);
      ctx.closePath();
      ctx.fill();
    }
  }, [
    peaks,
    bucketsPerSecond,
    canvasWidth,
    viewStartSec,
    viewDurationSec,
    totalDurationSec,
    currentTimeSec,
    selection,
    bookmarks,
    hoverTimeSec,
    hasAudio,
    isGenerating,
    lines,
    activeLineIndex,
    sessionLabel,
    darkMode,
    timeToX,
  ]);

  // Global mouse move/up for drag-to-select, edge trimming, overview pan
  useEffect(() => {
    if (!dragMode) return;
    const handleMove = (e: MouseEvent) => {
      if (dragMode.type === "overview-pan") {
        const canvas = overviewCanvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const rel = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const target = rel * effectiveTotal - dragMode.grabOffsetSec;
        const { start } = clampView(target, viewDurationSec);
        setViewStartSec(start);
        return;
      }

      const canvas = mainCanvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const t = Math.max(0, Math.min(effectiveTotal, xToTime(e.clientX, rect)));

      if (dragMode.type === "ruler-seek") {
        onSeek(t);
        return;
      }
      if (dragMode.type === "trim-start" && selection) {
        onSelectionChange({
          startSec: Math.max(0, Math.min(selection.endSec - 0.15, t)),
          endSec: selection.endSec,
        });
        return;
      }
      if (dragMode.type === "trim-end" && selection) {
        onSelectionChange({
          startSec: selection.startSec,
          endSec: Math.min(effectiveTotal, Math.max(selection.startSec + 0.15, t)),
        });
        return;
      }
      if (dragMode.type === "select") {
        const moved = Math.abs(e.clientX - dragMode.startX) >= 4 || dragMode.moved;
        if (moved) {
          const s = Math.min(dragMode.anchorSec, t);
          const en = Math.max(dragMode.anchorSec, t);
          if (en - s >= 0.08) onSelectionChange({ startSec: s, endSec: en });
          setDragMode({ ...dragMode, moved: true });
        }
      }
    };

    const handleUp = (e: MouseEvent) => {
      if (dragMode.type === "select" && !dragMode.moved && mainCanvasRef.current) {
        const rect = mainCanvasRef.current.getBoundingClientRect();
        const t = Math.max(0, Math.min(effectiveTotal, xToTime(e.clientX, rect)));
        onSeek(t);
      }
      setDragMode(null);
    };

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [dragMode, effectiveTotal, viewDurationSec, clampView, xToTime, selection, onSelectionChange, onSeek]);

  const handleMainMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!hasAudio) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const t = Math.max(0, Math.min(effectiveTotal, xToTime(e.clientX, rect)));
    const clickX = e.clientX - rect.left;

    if (selection) {
      const sx = timeToX(selection.startSec, rect.width);
      const ex = timeToX(selection.endSec, rect.width);
      if (Math.abs(clickX - sx) <= 9) {
        setDragMode({ type: "trim-start" });
        return;
      }
      if (Math.abs(clickX - ex) <= 9) {
        setDragMode({ type: "trim-end" });
        return;
      }
    }

    const hitBookmark = bookmarks.find(
      (b) =>
        e.clientY - rect.top <= 30 &&
        Math.abs(timeToX(b.timeSec, rect.width) - clickX) <= 8
    );
    if (hitBookmark) {
      onSeek(hitBookmark.timeSec);
      return;
    }

    setDragMode({ type: "select", anchorSec: t, startX: e.clientX, moved: false });
  };

  const handleMainMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!hasAudio) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setHoverTimeSec(Math.max(0, Math.min(effectiveTotal, xToTime(e.clientX, rect))));
    if (selection) {
      const clickX = e.clientX - rect.left;
      const sx = timeToX(selection.startSec, rect.width);
      const ex = timeToX(selection.endSec, rect.width);
      if (Math.abs(clickX - sx) <= 9 || Math.abs(clickX - ex) <= 9) {
        e.currentTarget.style.cursor = "ew-resize";
        return;
      }
    }
    e.currentTarget.style.cursor = "crosshair";
  };

  const handleMainWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (!hasAudio) return;
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      zoomBy(e.deltaY > 0 ? 1.28 : 0.78, xToTime(e.clientX, rect));
    } else if (Math.abs(e.deltaX) > 0) {
      e.preventDefault();
      const deltaSec = (e.deltaX / canvasWidth) * viewDurationSec;
      const { start } = clampView(viewStartSec + deltaSec, viewDurationSec);
      setViewStartSec(start);
    }
  };

  const handleOverviewMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!hasAudio) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const clickedSec = rel * effectiveTotal;
    if (clickedSec >= viewStartSec && clickedSec <= viewStartSec + viewDurationSec) {
      setDragMode({ type: "overview-pan", grabOffsetSec: clickedSec - viewStartSec });
    } else {
      const { start } = clampView(clickedSec - viewDurationSec / 2, viewDurationSec);
      setViewStartSec(start);
      onSeek(clickedSec);
      setDragMode({ type: "overview-pan", grabOffsetSec: viewDurationSec / 2 });
    }
  };

  const zoomRatio = useMemo(
    () => (effectiveTotal > 0 ? Math.max(1, effectiveTotal / viewDurationSec) : 1),
    [effectiveTotal, viewDurationSec]
  );

  return (
    <section
      aria-label="Amber waveform monitor and analog transport deck"
      className="hardware-panel rounded-[22px] p-4 sm:p-5 select-none shrink-0"
    >
      {/* Panel Top Bar: Jewel LED + Label | Zoom Hardware Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2.5">
          <span
            className={`w-2.5 h-2.5 rounded-full ${isPlaying || isGenerating ? "led-amber-active" : "led-amber"}`}
            aria-hidden="true"
          />
          <span className="text-[11px] font-semibold tracking-[0.14em] text-[#4c463d] dark:text-[#d6cfc1]">
            {isGenerating ? "SYNTHESIZING" : "WAVEFORM"}
          </span>
          {selection && (
            <span className="text-[11px] font-mono-tabular text-[#b85400] dark:text-[#f7a842]">
              · SEL {formatShortTime(selection.startSec)}–{formatShortTime(selection.endSec)}
              {selectedLineCount > 0 ? ` (${selectedLineCount} lines)` : ""}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-semibold tracking-[0.12em] text-[#7a7367] dark:text-[#9c9486] mr-1">
            ZOOM
          </span>
          <button
            type="button"
            onClick={() => zoomBy(1.5)}
            disabled={!hasAudio}
            className="hw-btn w-8 h-7 rounded-md flex items-center justify-center disabled:opacity-40 cursor-pointer"
            title="Zoom out"
            aria-label="Zoom out waveform"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono-tabular text-[11px] font-medium text-[#524c42] dark:text-[#cfc8ba] w-9 text-center">
            {zoomRatio.toFixed(1)}×
          </span>
          <button
            type="button"
            onClick={() => zoomBy(0.65)}
            disabled={!hasAudio}
            className="hw-btn w-8 h-7 rounded-md flex items-center justify-center disabled:opacity-40 cursor-pointer"
            title="Zoom in"
            aria-label="Zoom in waveform"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={zoomToFit}
            disabled={!hasAudio}
            className="hw-btn h-7 px-2.5 rounded-md text-[10.5px] font-semibold tracking-[0.06em] disabled:opacity-40 cursor-pointer flex items-center gap-1"
            title="Fit full audio track"
          >
            <Maximize2 className="w-3 h-3" />
            FIT
          </button>
        </div>
      </div>

      {/* Main Display Grid: Glowing Amber Waveform CRT + Live Analog VU Meter */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_224px] gap-4 items-stretch">
        <div
          ref={containerRef}
          className="amber-screen rounded-xl overflow-hidden flex flex-col min-w-0"
        >
          <canvas
            ref={overviewCanvasRef}
            onMouseDown={handleOverviewMouseDown}
            className="block w-full cursor-pointer border-b border-[#9d6f22]/40 dark:border-[#f5c65c]/15"
            aria-label="Full track overview navigator"
          />
          <canvas
            ref={mainCanvasRef}
            onMouseDown={handleMainMouseDown}
            onMouseMove={handleMainMouseMove}
            onMouseLeave={() => setHoverTimeSec(null)}
            onWheel={handleMainWheel}
            className="block w-full"
            aria-label="Interactive amber audio waveform"
          />
        </div>

        <VuMeter
          peaks={peaks}
          bucketsPerSecond={bucketsPerSecond}
          currentTimeSec={currentTimeSec}
          isPlaying={isPlaying}
          hasAudio={hasAudio}
          durationSec={totalDurationSec}
          darkMode={darkMode}
        />
      </div>

      {/* Sculpted Hardware Transport Button Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 mt-4">
        {/* Left: Primary Play / Stop / Loop / Seek */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onTogglePlay}
            disabled={!hasAudio}
            className="hw-btn-amber w-12 h-10 rounded-lg flex items-center justify-center disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            title={isPlaying ? "Pause (Space)" : "Play (Space)"}
            aria-label={isPlaying ? "Pause playback" : "Start playback"}
          >
            {isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onStop}
            disabled={!hasAudio}
            className="hw-btn w-10 h-10 rounded-lg flex items-center justify-center disabled:opacity-40 cursor-pointer"
            title="Stop and rewind to start"
            aria-label="Stop playback"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
          </button>

          <button
            type="button"
            onClick={onToggleLoopSelection}
            disabled={!hasAudio}
            className={`h-10 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.07em] disabled:opacity-40 cursor-pointer ${
              loopSelection ? "hw-on-switch" : "hw-btn"
            }`}
            title="Loop selected region (L)"
          >
            <Repeat className="w-3.5 h-3.5" />
            LOOP
          </button>

          <div className="h-6 w-px bg-[#d5cfc3] dark:bg-[#3a3630] mx-1 hidden sm:block" aria-hidden="true" />

          <button
            type="button"
            onClick={() => onSeek(Math.max(0, currentTimeSec - 10))}
            disabled={!hasAudio}
            className="hw-btn h-10 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11px] font-mono-tabular font-semibold disabled:opacity-40 cursor-pointer"
            title="Back 10 seconds"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            10
          </button>

          <button
            type="button"
            onClick={() => onStepLine(-1)}
            disabled={!hasAudio}
            className="hw-btn w-9 h-10 rounded-lg flex items-center justify-center disabled:opacity-40 cursor-pointer"
            title="Previous Bangla line ([)"
            aria-label="Previous line"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => onStepLine(1)}
            disabled={!hasAudio}
            className="hw-btn w-9 h-10 rounded-lg flex items-center justify-center disabled:opacity-40 cursor-pointer"
            title="Next Bangla line (])"
            aria-label="Next line"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => onSeek(Math.min(effectiveTotal, currentTimeSec + 10))}
            disabled={!hasAudio}
            className="hw-btn h-10 px-2.5 rounded-lg inline-flex items-center gap-1 text-[11px] font-mono-tabular font-semibold disabled:opacity-40 cursor-pointer"
            title="Forward 10 seconds"
          >
            10
            <RotateCw className="w-3.5 h-3.5" />
          </button>

          {/* Selection quick actions */}
          {selection ? (
            <div className="flex items-center gap-1.5 ml-1">
              <button
                type="button"
                onClick={onPlaySelectionOnly}
                className="hw-on-switch h-10 px-3 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.05em] cursor-pointer whitespace-nowrap"
              >
                <Play className="w-3 h-3 fill-current" />
                PLAY SEL
              </button>
              <button
                type="button"
                onClick={onDownloadSelection}
                className="hw-btn h-10 px-3 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.05em] cursor-pointer whitespace-nowrap"
                title="Save selected clip as WAV"
              >
                <Scissors className="w-3.5 h-3.5" />
                CLIP
              </button>
              <button
                type="button"
                onClick={() => onSelectionChange(null)}
                className="hw-btn w-9 h-10 rounded-lg flex items-center justify-center cursor-pointer"
                title="Clear selection"
                aria-label="Clear selection"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowMarkersPop((v) => !v)}
                disabled={!hasAudio}
                className="hw-btn h-10 px-3 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                title="Cue markers"
              >
                <BookmarkIcon className="w-3.5 h-3.5 text-[#c96200] dark:text-[#f7a842]" />
                {bookmarks.length}
              </button>
              {showMarkersPop && (
                <div className="hardware-panel absolute left-0 bottom-full mb-2 w-72 rounded-xl z-40 p-2.5">
                  <div className="flex items-center justify-between px-2 py-1 border-b border-[#dad4c7] dark:border-[#3b3730] mb-1.5">
                    <span className="text-[11px] font-semibold tracking-[0.08em]">MARKERS</span>
                    <button
                      type="button"
                      onClick={() => onAddBookmark(currentTimeSec)}
                      className="text-[11px] font-semibold text-[#c96200] dark:text-[#f7a842] hover:underline cursor-pointer"
                    >
                      + Pin {formatShortTime(currentTimeSec)}
                    </button>
                  </div>
                  {bookmarks.length === 0 ? (
                    <p className="text-xs text-[#706a5f] dark:text-[#9c9486] px-2 py-3 text-center">
                      No markers pinned yet. Press B while listening.
                    </p>
                  ) : (
                    <div className="max-h-48 overflow-y-auto script-scroll space-y-1">
                      {bookmarks
                        .slice()
                        .sort((a, b) => a.timeSec - b.timeSec)
                        .map((bm) => (
                          <div
                            key={bm.id}
                            className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md hover:bg-black/5 dark:hover:bg-white/5 text-xs"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                onSeek(bm.timeSec);
                                setShowMarkersPop(false);
                              }}
                              className="flex items-center gap-2 min-w-0 text-left flex-1 cursor-pointer"
                            >
                              <span className="font-mono-tabular text-[#c96200] dark:text-[#f7a842] shrink-0">
                                {formatShortTime(bm.timeSec)}
                              </span>
                              <span className="font-bangla truncate">{bm.label}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteBookmark(bm.id)}
                              className="text-[#8a8376] hover:text-rose-700 cursor-pointer"
                              aria-label="Remove marker"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Generate / Resume / Open File / Export WAV */}
        <div className="flex flex-wrap items-center gap-2">
          {isGenerating ? (
            <>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-mono-tabular font-semibold text-[#c96200] dark:text-[#f7a842] mr-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {genStatusLabel}
              </span>
              <button
                type="button"
                onClick={onPauseGen}
                className="hw-on-switch h-10 px-4 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.07em] cursor-pointer whitespace-nowrap"
              >
                <Pause className="w-3.5 h-3.5 fill-current" />
                PAUSE
              </button>
            </>
          ) : (
            <>
              {hasPartialAudio && (
                <button
                  type="button"
                  onClick={onResumeGen}
                  className="hw-btn-amber h-10 px-4 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.07em] cursor-pointer whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  RESUME ({readyChunkCount}/{totalChunkCount})
                </button>
              )}

              <button
                type="button"
                onClick={onGenerateFresh}
                disabled={!canGenerate}
                className={`h-10 px-4 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.07em] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap ${
                  hasPartialAudio ? "hw-btn" : "hw-btn-amber"
                }`}
              >
                {readyChunkCount > 0 ? "REGENERATE" : "GENERATE VOICE"}
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onUploadFile}
            className="hw-btn h-10 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.07em] cursor-pointer whitespace-nowrap"
          >
            <FileUp className="w-3.5 h-3.5" />
            OPEN FILE
          </button>

          <button
            type="button"
            onClick={onDownloadFull}
            disabled={!hasAudio}
            className="hw-btn h-10 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.07em] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            title="Download full generated WAV audio"
          >
            <Download className="w-3.5 h-3.5" />
            WAV
          </button>
        </div>
      </div>
    </section>
  );
};
