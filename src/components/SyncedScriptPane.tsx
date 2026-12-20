import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Search, X } from "lucide-react";
import type { ScriptLine, TimeSelection, TtsChunkPlan } from "../types";
import { formatShortTime } from "../lib/banglaChunker";

interface SyncedScriptPaneProps {
  lines: ScriptLine[];
  chunks: TtsChunkPlan[];
  hasText: boolean;
  hasAudio: boolean;
  activeLineIndex: number;
  selection: TimeSelection | null;
  selectedLineIndices: Set<number>;
  autoScroll: boolean;
  onToggleAutoScroll: () => void;
  onJumpToLine: (line: ScriptLine) => void;
  onSelectLineRange: (startLine: ScriptLine, endLine: ScriptLine) => void;
  onClearSelection: () => void;
}

export const SyncedScriptPane: React.FC<SyncedScriptPaneProps> = ({
  lines,
  chunks,
  hasText,
  hasAudio,
  activeLineIndex,
  selection,
  selectedLineIndices,
  autoScroll,
  onToggleAutoScroll,
  onJumpToLine,
  onSelectLineRange,
  onClearSelection,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [copiedSel, setCopiedSel] = useState(false);
  const lastClickedLineRef = useRef<number | null>(null);
  const lineRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const chunkStatusMap = useMemo(() => {
    const map = new Map<number, TtsChunkPlan["status"]>();
    for (const c of chunks) {
      map.set(c.chunkIndex, c.status);
    }
    return map;
  }, [chunks]);

  const paragraphs = useMemo(() => {
    const groups: Array<{ paragraphIndex: number; items: ScriptLine[] }> = [];
    for (const line of lines) {
      if (!line.text) continue;
      const last = groups[groups.length - 1];
      if (last && last.paragraphIndex === line.paragraphIndex) {
        last.items.push(line);
      } else {
        groups.push({ paragraphIndex: line.paragraphIndex, items: [line] });
      }
    }
    return groups;
  }, [lines]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const matchedLineIndices = useMemo(() => {
    if (!normalizedQuery) return new Set<number>();
    const set = new Set<number>();
    for (const line of lines) {
      if (line.text.toLowerCase().includes(normalizedQuery)) {
        set.add(line.lineIndex);
      }
    }
    return set;
  }, [lines, normalizedQuery]);

  useEffect(() => {
    if (!autoScroll || activeLineIndex < 0 || !hasAudio || selection) return;
    const el = lineRefs.current[activeLineIndex];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeLineIndex, autoScroll, hasAudio, selection]);

  const firstSelectedIndex = useMemo(() => {
    if (selectedLineIndices.size === 0) return -1;
    let min = Infinity;
    for (const idx of selectedLineIndices) {
      if (idx < min) min = idx;
    }
    return min === Infinity ? -1 : min;
  }, [selectedLineIndices]);

  const prevFirstSelRef = useRef(-1);
  useEffect(() => {
    if (firstSelectedIndex >= 0 && firstSelectedIndex !== prevFirstSelRef.current) {
      const el = lineRefs.current[firstSelectedIndex];
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
    prevFirstSelRef.current = firstSelectedIndex;
  }, [firstSelectedIndex]);

  const selectedLinesText = useMemo(() => {
    if (selectedLineIndices.size === 0) return "";
    return lines
      .filter((l) => selectedLineIndices.has(l.lineIndex) && l.text)
      .map((l) => l.text)
      .join(" ");
  }, [lines, selectedLineIndices]);

  const handleCopySelectedText = async () => {
    if (!selectedLinesText) return;
    try {
      await navigator.clipboard.writeText(selectedLinesText);
      setCopiedSel(true);
      setTimeout(() => setCopiedSel(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleLineClick = (e: React.MouseEvent, line: ScriptLine) => {
    if (e.shiftKey && lastClickedLineRef.current !== null) {
      const prevLine = lines[lastClickedLineRef.current];
      if (prevLine) {
        onSelectLineRange(prevLine, line);
        return;
      }
    }
    lastClickedLineRef.current = line.lineIndex;
    onJumpToLine(line);
  };

  const visibleCount = lines.filter((l) => Boolean(l.text)).length;

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-[#ded9cd] dark:border-[#36322c] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-semibold tracking-[0.11em] text-[#4c463d] dark:text-[#d8d2c5] whitespace-nowrap">
            SYNCED SCRIPT
          </span>
          {visibleCount > 0 && (
            <span className="text-[11px] font-mono-tabular text-[#80786b] dark:text-[#9c9486] whitespace-nowrap">
              · {visibleCount} lines
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#8a8275] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Find word…"
              className="hw-well w-36 sm:w-44 pl-8 pr-6 py-1 text-xs font-bangla rounded-md text-[#2c2924] dark:text-[#ede9e0] placeholder:text-[#9a9284] focus:outline-none focus:border-[#f08214]"
              aria-label="Search within script"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#8a8275] hover:text-[#2c2924] dark:hover:text-white cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleAutoScroll}
            className={`px-2.5 py-1 rounded-md text-[10.5px] font-semibold tracking-[0.06em] cursor-pointer whitespace-nowrap ${
              autoScroll ? "hw-on-switch" : "hw-off-switch"
            }`}
            title="Auto-scroll script to active spoken line"
          >
            {autoScroll ? "SYNC ON" : "SYNC OFF"}
          </button>
        </div>
      </div>

      {/* Matched Audio Selection Strip */}
      {selection && selectedLineIndices.size > 0 && (
        <div className="flex items-center justify-between gap-2 px-4 py-2 bg-[#fae9c3] dark:bg-[#3f2e10] border-b border-[#e5c273] dark:border-[#6e4f16] text-xs shrink-0">
          <div className="flex items-center gap-2 min-w-0 text-[#4e3103] dark:text-[#f8d78e] font-mono-tabular">
            <span className="font-semibold font-sans whitespace-nowrap">Matched</span>
            <span>·</span>
            <span className="whitespace-nowrap">
              {formatShortTime(selection.startSec)}–{formatShortTime(selection.endSec)}
            </span>
            <span>·</span>
            <span className="whitespace-nowrap">{selectedLineIndices.size} lines</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCopySelectedText}
              className="hw-btn inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap"
            >
              {copiedSel ? <Check className="w-3 h-3 text-[#c96200]" /> : <Copy className="w-3 h-3" />}
              {copiedSel ? "COPIED" : "COPY"}
            </button>
            <button
              type="button"
              onClick={onClearSelection}
              className="p-1 rounded text-[#6d480a] dark:text-[#f5c96e] hover:bg-black/5 cursor-pointer"
              aria-label="Clear selection"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {normalizedQuery && (
        <div className="px-4 py-1.5 bg-[#ece9e1] dark:bg-[#1e1c19] border-b border-[#ded9cd] dark:border-[#36322c] text-[11px] text-[#60594e] dark:text-[#b2aa9c] shrink-0">
          {matchedLineIndices.size} matching {matchedLineIndices.size === 1 ? "line" : "lines"} — click to jump to audio
        </div>
      )}

      {/* Script Reading Well */}
      <div className="flex-1 overflow-y-auto script-scroll px-4 py-3 min-h-[220px]">
        {!hasText || paragraphs.length === 0 ? (
          <div className="h-full min-h-[190px] flex flex-col items-center justify-center text-center max-w-sm mx-auto py-8">
            <p className="text-sm font-semibold text-[#3f3a32] dark:text-[#dfd9cc] mb-1">
              Synced Bangla lines appear here
            </p>
            <p className="text-xs text-[#7a7367] dark:text-[#9c9486] leading-relaxed">
              Generate audio, then drag across the glowing amber waveform above to automatically highlight and identify the exact spoken lines.
            </p>
          </div>
        ) : (
          <div className="space-y-3.5">
            {paragraphs.map((group) => (
              <div key={group.paragraphIndex} className="space-y-1">
                {group.items.map((line) => {
                  const isActive = hasAudio && line.lineIndex === activeLineIndex;
                  const isSelected = selectedLineIndices.has(line.lineIndex);
                  const isSearchMatch = matchedLineIndices.has(line.lineIndex);
                  const chunkStatus = chunkStatusMap.get(line.chunkIndex);
                  const isChunkReady = chunkStatus === "ready";
                  const isChunkGenerating = chunkStatus === "generating";

                  let rowClass =
                    "group flex items-start gap-3 px-3 py-2 rounded-lg transition-colors cursor-pointer ";
                  if (isSelected && isActive) {
                    rowClass +=
                      "bg-[#f7d996] dark:bg-[#5c3e0d] ring-1 ring-[#d97706] text-[#281802] dark:text-[#fff5dc]";
                  } else if (isSelected) {
                    rowClass +=
                      "bg-[#faecc7] dark:bg-[#46310b] ring-1 ring-[#e5a83b] text-[#2c1c03] dark:text-[#fdecc4]";
                  } else if (isActive) {
                    rowClass +=
                      "bg-[#f2e8d2] dark:bg-[#332919] ring-1 ring-[#f08214]/70 text-[#261c0b] dark:text-[#fff4da]";
                  } else if (isSearchMatch) {
                    rowClass +=
                      "bg-[#e6e1d3] dark:bg-[#2c2821] ring-1 ring-[#b89f69] text-[#2c2924] dark:text-[#ede9e0]";
                  } else if (isChunkGenerating) {
                    rowClass += "bg-[#ece9e1]/70 dark:bg-[#282520] text-[#595348] dark:text-[#c7bfb1]";
                  } else {
                    rowClass +=
                      "hover:bg-[#ece8df] dark:hover:bg-[#2a2722] text-[#2e2a24] dark:text-[#e5dfd3]";
                  }

                  return (
                    <div
                      key={line.id}
                      ref={(el) => {
                        lineRefs.current[line.lineIndex] = el;
                      }}
                      onClick={(e) => handleLineClick(e, line)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onJumpToLine(line);
                        }
                      }}
                      className={rowClass}
                      title={
                        isChunkReady
                          ? `Jump to ${formatShortTime(line.startTime)} (Shift+Click to select range)`
                          : "Estimated time until audio chunk finishes"
                      }
                    >
                      <span
                        className={`font-mono-tabular text-[11px] pt-1 w-11 shrink-0 text-right select-none ${
                          isSelected || isActive
                            ? "text-[#b85400] dark:text-[#f7b14d] font-semibold"
                            : isChunkReady
                              ? "text-[#7a7264] dark:text-[#a69e90]"
                              : "text-[#b3ac9e] dark:text-[#5c564b]"
                        }`}
                      >
                        {formatShortTime(line.startTime)}
                      </span>
                      <p className="font-bangla text-[15.5px] leading-[1.72] flex-1 min-w-0 break-words">
                        {line.text}
                      </p>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Footer Info */}
      <div className="px-4 py-1.5 border-t border-[#e0dbd0] dark:border-[#36322c] flex items-center justify-between text-[10.5px] font-mono-tabular text-[#7a7367] dark:text-[#9c9486] shrink-0">
        <span>Click line to jump · Shift+Click to select range</span>
        <span>
          {chunks.filter((c) => c.status === "ready").length}/{chunks.length} CHUNKS
        </span>
      </div>
    </div>
  );
};
