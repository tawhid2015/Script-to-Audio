import React, { useEffect, useState } from "react";
import { Eye, EyeOff, KeyRound, Plus, Trash2 } from "lucide-react";
import type { ApiKeyRuntimeState, UserApiKeyEntry } from "../types";
import { maskApiKey } from "../lib/apiKeys";

interface ApiKeyVaultProps {
  apiKeys: UserApiKeyEntry[];
  runtimeMap: Record<string, ApiKeyRuntimeState>;
  pacingDelaySec: number;
  onPacingDelayChange: (sec: number) => void;
  onAddKeys: (rawInput: string) => number;
  onToggleKey: (id: string) => void;
  onDeleteKey: (id: string) => void;
  onClearAllKeys: () => void;
}

export const ApiKeyVault: React.FC<ApiKeyVaultProps> = ({
  apiKeys,
  runtimeMap,
  pacingDelaySec,
  onPacingDelayChange,
  onAddKeys,
  onToggleKey,
  onDeleteKey,
  onClearAllKeys,
}) => {
  const [rawInput, setRawInput] = useState("");
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());
  const [confirmClear, setConfirmClear] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Tick every second only when any key is on cooldown so countdowns stay live
  const hasCooldown = apiKeys.some((k) => {
    const rt = runtimeMap[k.id];
    return rt?.status === "cooldown" && (rt.cooldownUntil || 0) > nowMs;
  });

  useEffect(() => {
    if (!hasCooldown) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [hasCooldown]);

  const handleAdd = () => {
    const added = onAddKeys(rawInput);
    if (added > 0) setRawInput("");
  };

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const enabledCount = apiKeys.filter((k) => k.enabled).length;

  return (
    <div className="hw-well rounded-xl p-4 space-y-4">
      {/* Header + Browser-only privacy note */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <KeyRound className="w-3.5 h-3.5 text-[#c96200] dark:text-[#f7a842]" />
            <span className="text-[11px] font-semibold tracking-[0.1em] text-[#35312a] dark:text-[#f0ece3]">
              MULTI-KEY ROTATION VAULT
            </span>
            <span className="text-[11px] font-mono-tabular text-[#80786b] dark:text-[#9c9486]">
              · {enabledCount}/{apiKeys.length} active
            </span>
          </div>
          <p className="text-xs text-[#6e675b] dark:text-[#a69e90] mt-1">
            Keys are saved only in <strong className="font-semibold text-[#3f3a32] dark:text-[#e5dfd3]">this browser</strong> (never uploaded to the server or cloud). When one key hits a rate limit, synthesis automatically switches to the next key without losing audio progress.
          </p>
        </div>

        <label className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.06em] text-[#5c5548] dark:text-[#c7bfb1] shrink-0">
          <span>GAP</span>
          <select
            value={pacingDelaySec}
            onChange={(e) => onPacingDelayChange(Number(e.target.value))}
            className="hw-btn h-8 px-2 rounded-md text-xs font-mono-tabular cursor-pointer"
            title="Pause between Gemini API calls to avoid hitting burst rate limits"
          >
            <option value={0}>0.0s</option>
            <option value={0.5}>0.5s</option>
            <option value={1}>1.0s</option>
            <option value={1.5}>1.5s</option>
            <option value={2.5}>2.5s</option>
            <option value={4}>4.0s</option>
          </select>
        </label>
      </div>

      {/* Bulk Paste / Add Key Form */}
      <div className="flex flex-col sm:flex-row items-stretch gap-2">
        <textarea
          value={rawInput}
          onChange={(e) => setRawInput(e.target.value)}
          rows={2}
          placeholder="Paste one or multiple Gemini API keys (one per line or comma-separated)…"
          spellCheck={false}
          autoComplete="off"
          className="flex-1 rounded-lg px-3 py-2 text-xs font-mono-tabular bg-white dark:bg-[#141311] border border-[#d6d0c3] dark:border-[#3b3730] text-[#2c2924] dark:text-[#ede9e0] placeholder:text-[#9a9284] focus:outline-none focus:border-[#f08214] resize-none"
        />
        <button
          type="button"
          onClick={handleAdd}
          disabled={rawInput.trim().length < 16}
          className="hw-btn-amber px-4 py-2 rounded-lg inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold tracking-[0.07em] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          ADD KEY(S)
        </button>
      </div>

      {/* Saved Keys List */}
      {apiKeys.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[#cfc9bc] dark:border-[#3d3830] px-4 py-5 text-center text-xs text-[#7a7367] dark:text-[#9c9486]">
          No Gemini API keys saved in this browser yet. Paste your own key(s) above to unlock Studio API mode, or stay on <strong className="text-[#3f3a32] dark:text-[#e5dfd3]">Built-In Unlimited</strong> mode with zero keys required.
        </div>
      ) : (
        <div className="space-y-1.5">
          {apiKeys.map((entry) => {
            const rt = runtimeMap[entry.id];
            const isRevealed = revealedIds.has(entry.id);
            const cooldownRemSec =
              rt?.status === "cooldown" && rt.cooldownUntil
                ? Math.max(0, Math.ceil((rt.cooldownUntil - nowMs) / 1000))
                : 0;

            let statusText = entry.enabled ? "READY" : "OFF";
            let statusClass = "text-[#7a7367] dark:text-[#9c9486]";
            if (!entry.enabled) {
              statusText = "PAUSED";
            } else if (rt?.status === "active") {
              statusText = "IN USE";
              statusClass = "text-[#c96200] dark:text-[#f7b14d] font-semibold";
            } else if (rt?.status === "cooldown" && cooldownRemSec > 0) {
              statusText = `WAIT ${cooldownRemSec}s`;
              statusClass = "text-amber-700 dark:text-amber-400 font-semibold";
            } else if (rt?.status === "invalid") {
              statusText = "INVALID";
              statusClass = "text-rose-700 dark:text-rose-400 font-semibold";
            } else if (rt && rt.successCount > 0) {
              statusText = `OK (${rt.successCount})`;
              statusClass = "text-emerald-700 dark:text-emerald-400 font-semibold";
            }

            return (
              <div
                key={entry.id}
                className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 px-3 py-2 rounded-lg bg-white/80 dark:bg-[#23211d] border border-[#dfdad0] dark:border-[#36322c]"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onToggleKey(entry.id)}
                    className={`w-9 h-6 rounded text-[9.5px] font-semibold tracking-[0.06em] shrink-0 cursor-pointer ${
                      entry.enabled ? "hw-on-switch" : "hw-off-switch"
                    }`}
                  >
                    {entry.enabled ? "ON" : "OFF"}
                  </button>
                  <span className="text-xs font-semibold text-[#35312a] dark:text-[#ece7dc] shrink-0">
                    {entry.label}
                  </span>
                  <span className="font-mono-tabular text-[11px] text-[#6d665a] dark:text-[#a69e90] truncate">
                    {isRevealed ? entry.key : maskApiKey(entry.key)}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className={`font-mono-tabular text-[10.5px] tracking-[0.05em] ${statusClass}`}>
                    {statusText}
                  </span>
                  <button
                    type="button"
                    onClick={() => toggleReveal(entry.id)}
                    className="hw-btn p-1.5 rounded cursor-pointer"
                    title={isRevealed ? "Hide key" : "Reveal key"}
                    aria-label={isRevealed ? "Hide key" : "Reveal key"}
                  >
                    {isRevealed ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteKey(entry.id)}
                    className="hw-btn p-1.5 rounded text-rose-700 dark:text-rose-400 cursor-pointer"
                    title="Remove key from browser"
                    aria-label="Remove key from browser"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}

          <div className="flex items-center justify-end pt-1">
            {confirmClear ? (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-rose-700 dark:text-rose-400">Clear all saved keys from this browser?</span>
                <button
                  type="button"
                  onClick={() => {
                    onClearAllKeys();
                    setConfirmClear(false);
                  }}
                  className="px-2.5 py-1 rounded bg-rose-700 text-white text-[11px] font-semibold cursor-pointer"
                >
                  YES
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="text-[#6e675b] hover:text-[#2c2924] dark:hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="text-[11px] text-[#7a7367] hover:text-rose-700 dark:hover:text-rose-400 cursor-pointer"
              >
                Clear all browser keys
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
