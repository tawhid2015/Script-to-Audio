import React, { useMemo, useState } from "react";
import {
  ArrowUpRight,
  Bookmark,
  FileText,
  Search,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import type { SessionRecord, StorageSummary } from "../types";
import { formatBytes, formatShortTime } from "../lib/banglaChunker";

interface HistoryViewProps {
  sessions: SessionRecord[];
  activeSessionId: string;
  storageSummary: StorageSummary;
  onOpenSession: (sessionId: string) => void;
  onDeleteText: (sessionId: string) => void;
  onDeleteAudio: (sessionId: string) => void;
  onDeleteBookmarks: (sessionId: string) => void;
  onDeleteFull: (sessionId: string) => void;
  onClearAll: () => void;
}

type FilterMode = "all" | "audio" | "text" | "partial";

function formatSavedDate(ts: number): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(ts));
  } catch {
    return "";
  }
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  sessions,
  activeSessionId,
  storageSummary,
  onOpenSession,
  onDeleteText,
  onDeleteAudio,
  onDeleteBookmarks,
  onDeleteFull,
  onClearAll,
}) => {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterMode>("all");
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((s) => {
      if (filter === "audio" && !s.hasAudio) return false;
      if (filter === "text" && !s.hasText) return false;
      if (filter === "partial" && !(s.hasAudio && s.completedChunks < s.chunkCount)) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.textSnippet.toLowerCase().includes(q) ||
        s.voice.toLowerCase().includes(q)
      );
    });
  }, [sessions, query, filter]);

  return (
    <div className="hardware-panel rounded-[22px] p-5 sm:p-6 flex flex-col gap-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-[#ddd8cc] dark:border-[#36322c]">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="w-2 h-2 rounded-full led-amber" aria-hidden="true" />
            <span className="text-[11px] font-semibold tracking-[0.14em] text-[#5c5548] dark:text-[#b8b0a1]">
              ARCHIVE LOG
            </span>
          </div>
          <h2 className="text-xl font-semibold tracking-tight text-[#2b2722] dark:text-[#f0ece3]">
            Saved Sessions
          </h2>
          <p className="text-xs text-[#6e675b] dark:text-[#a69e90] mt-1">
            Every script and generated track auto-saves locally. Delete only saved text, only audio, markers, or the complete entry.
          </p>
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <div className="text-right">
            <div className="text-[10px] font-semibold tracking-[0.1em] text-[#7a7367] dark:text-[#9c9486]">
              LOCAL STORAGE
            </div>
            <div className="text-sm font-semibold font-mono-tabular text-[#2c2924] dark:text-[#f0ece3]">
              {formatBytes(storageSummary.totalBytes)}
            </div>
            <div className="text-[11px] font-mono-tabular text-[#7a7367] dark:text-[#9c9486]">
              {formatBytes(storageSummary.audioBytes)} wav · {formatBytes(storageSummary.textBytes)} text
            </div>
          </div>

          {sessions.length > 0 &&
            (confirmClearAll ? (
              <div className="flex items-center gap-2 hw-well rounded-lg px-3 py-1.5">
                <span className="text-xs text-rose-700 dark:text-rose-400 font-medium whitespace-nowrap">
                  Clear all?
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onClearAll();
                    setConfirmClearAll(false);
                  }}
                  className="px-2.5 py-1 rounded bg-rose-700 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                >
                  YES
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className="px-1.5 py-1 text-[11px] text-[#6e675b] hover:text-[#2c2924] dark:hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="hw-btn inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-[11px] font-semibold tracking-[0.06em] text-rose-700 dark:text-rose-400 cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                CLEAR ALL
              </button>
            ))}
        </div>
      </div>

      {/* Filters & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="hw-dock inline-flex items-center gap-1 p-1 rounded-xl">
          {(
            [
              { id: "all", label: `All (${sessions.length})` },
              { id: "audio", label: "With Audio" },
              { id: "text", label: "With Text" },
              { id: "partial", label: "In Progress" },
            ] as Array<{ id: FilterMode; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold tracking-[0.05em] transition-colors whitespace-nowrap cursor-pointer ${
                filter === tab.id
                  ? "hw-btn text-[#c96200] dark:text-[#f7a842]"
                  : "text-[#635c50] dark:text-[#9c9486] hover:text-[#2c2924] dark:hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#8a8275] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search saved sessions…"
            className="hw-well w-64 pl-9 pr-8 py-2 text-xs rounded-lg text-[#2c2924] dark:text-[#ede9e0] placeholder:text-[#9a9284] focus:outline-none focus:border-[#f08214]"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8a8275] hover:text-[#2c2924] dark:hover:text-white cursor-pointer"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Session Rows */}
      {filtered.length === 0 ? (
        <div className="hw-well rounded-xl px-6 py-14 text-center">
          <p className="text-sm font-semibold text-[#3f3a32] dark:text-[#dfd9cc]">
            {sessions.length === 0 ? "No saved sessions yet" : "No sessions match your filter"}
          </p>
          <p className="text-xs text-[#7a7367] dark:text-[#9c9486] mt-1 max-w-md mx-auto">
            {sessions.length === 0
              ? "Paste or open a Bangla script in the Script tab — it saves automatically as you type and generate audio."
              : "Try clearing the search box or switching filters."}
          </p>
        </div>
      ) : (
        <div className="hw-well rounded-xl overflow-hidden divide-y divide-[#e2ddd1] dark:divide-[#302c26]">
          <div className="hidden md:grid grid-cols-[minmax(0,2.2fr)_110px_90px_95px_130px_280px] gap-4 px-5 py-2.5 text-[10.5px] font-semibold tracking-[0.09em] text-[#7a7367] dark:text-[#9c9486] bg-[#ede9e0]/70 dark:bg-[#1f1d1a]">
            <div>SESSION &amp; EXCERPT</div>
            <div>VOICE</div>
            <div className="text-right">DURATION</div>
            <div className="text-right">SIZE</div>
            <div className="text-right">SAVED</div>
            <div className="text-right">MANAGE DATA</div>
          </div>

          {filtered.map((session) => {
            const isActive = session.id === activeSessionId;
            const totalBytes = (session.audioBytes || 0) + (session.textBytes || 0);
            const confirming = confirmDeleteId === session.id;

            return (
              <div
                key={session.id}
                className={`grid grid-cols-1 md:grid-cols-[minmax(0,2.2fr)_110px_90px_95px_130px_280px] gap-3 md:gap-4 items-center px-5 py-3.5 transition-colors ${
                  isActive
                    ? "bg-[#f8ead0]/55 dark:bg-[#3a2a0d]/40"
                    : "hover:bg-[#f2eee5]/70 dark:hover:bg-[#24211d]"
                }`}
              >
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onOpenSession(session.id)}
                    className="group inline-flex items-center gap-1.5 text-left max-w-full cursor-pointer"
                  >
                    <span className="font-bangla text-sm font-semibold text-[#2b2722] dark:text-[#f0ece3] group-hover:text-[#c96200] dark:group-hover:text-[#f7a842] truncate">
                      {session.title}
                    </span>
                    <ArrowUpRight className="w-3.5 h-3.5 text-[#8a8275] group-hover:text-[#c96200] shrink-0" />
                  </button>
                  <p className="font-bangla text-xs text-[#706a5f] dark:text-[#a69e90] truncate mt-0.5">
                    {session.textSnippet || "(Empty script)"}
                  </p>
                  <div className="flex items-center flex-wrap gap-1.5 text-[11px] text-[#80786b] dark:text-[#9c9486] mt-0.5">
                    <span>{session.hasText ? `${session.wordCount} words` : "No text"}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {session.hasAudio
                        ? `${session.completedChunks}/${session.chunkCount} chunks`
                        : "No audio"}
                    </span>
                    {session.bookmarks.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{session.bookmarks.length} markers</span>
                      </>
                    )}
                    {isActive && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#c96200] dark:text-[#f7a842] font-semibold">
                          Loaded
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="text-xs">
                  <div className="font-semibold text-[#35312a] dark:text-[#e5dfd3]">
                    {session.voice}
                  </div>
                  <div className="text-[11px] text-[#7a7367] dark:text-[#9c9486] capitalize">
                    {session.style}
                  </div>
                </div>

                <div className="md:text-right font-mono-tabular text-xs text-[#35312a] dark:text-[#e5dfd3]">
                  {session.totalDurationSec > 0
                    ? formatShortTime(session.totalDurationSec)
                    : "—"}
                </div>

                <div className="md:text-right font-mono-tabular text-xs text-[#595246] dark:text-[#c7bfb1]">
                  <div>{formatBytes(totalBytes)}</div>
                  {session.hasAudio && (
                    <div className="text-[10.5px] text-[#8a8275] dark:text-[#8f8779]">
                      {formatBytes(session.audioBytes)} wav
                    </div>
                  )}
                </div>

                <div className="md:text-right text-[11px] font-mono-tabular text-[#706a5f] dark:text-[#9c9486]">
                  {formatSavedDate(session.updatedAt)}
                </div>

                <div className="flex items-center md:justify-end gap-1.5 flex-wrap">
                  {confirming ? (
                    <div className="flex items-center gap-1.5 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 rounded-md px-2 py-1">
                      <span className="text-[11px] text-rose-800 dark:text-rose-200">Delete?</span>
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteFull(session.id);
                          setConfirmDeleteId(null);
                        }}
                        className="px-2 py-0.5 rounded bg-rose-700 text-white text-[11px] font-semibold cursor-pointer"
                      >
                        YES
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-1 text-[11px] text-[#6e675b] dark:text-[#c7bfb1] cursor-pointer"
                      >
                        No
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => onOpenSession(session.id)}
                        className="hw-btn-amber px-2.5 py-1 rounded-md text-[10.5px] font-semibold tracking-[0.05em] cursor-pointer whitespace-nowrap"
                      >
                        OPEN
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteText(session.id)}
                        disabled={!session.hasText}
                        className="hw-btn inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-semibold disabled:opacity-30 cursor-pointer whitespace-nowrap"
                        title="Delete saved text only (keeps audio)"
                      >
                        <FileText className="w-3 h-3" />
                        TXT
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteAudio(session.id)}
                        disabled={!session.hasAudio}
                        className="hw-btn inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-semibold disabled:opacity-30 cursor-pointer whitespace-nowrap"
                        title="Delete saved audio only (keeps text)"
                      >
                        <Volume2 className="w-3 h-3" />
                        WAV
                      </button>
                      {session.bookmarks.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onDeleteBookmarks(session.id)}
                          className="hw-btn p-1.5 rounded-md cursor-pointer"
                          title="Clear saved markers"
                          aria-label="Clear saved markers"
                        >
                          <Bookmark className="w-3 h-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(session.id)}
                        className="hw-btn p-1.5 rounded-md text-rose-700 dark:text-rose-400 cursor-pointer"
                        title="Delete complete session"
                        aria-label="Delete complete session"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
