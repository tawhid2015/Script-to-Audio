import type { EngineMode, UserApiKeyEntry } from "../types";

const KEYS_STORAGE_KEY = "kotha_user_gemini_keys_v1";
const ENGINE_MODE_KEY = "kotha_engine_mode_v1";
const PACING_DELAY_KEY = "kotha_api_pacing_sec_v1";

function genKeyId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `k_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function loadBrowserApiKeys(): UserApiKeyEntry[] {
  try {
    const raw = localStorage.getItem(KEYS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is UserApiKeyEntry =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as UserApiKeyEntry).key === "string" &&
          (item as UserApiKeyEntry).key.trim().length >= 16
      )
      .map((item, idx) => ({
        id: item.id || genKeyId(),
        label: item.label || `Key ${idx + 1}`,
        key: item.key.trim(),
        enabled: item.enabled !== false,
        addedAt: typeof item.addedAt === "number" ? item.addedAt : Date.now(),
      }));
  } catch {
    return [];
  }
}

export function saveBrowserApiKeys(keys: UserApiKeyEntry[]): void {
  try {
    localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // ignore storage errors
  }
}

export function clearBrowserApiKeys(): void {
  try {
    localStorage.removeItem(KEYS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function maskApiKey(key: string): string {
  const k = key.trim();
  if (k.length <= 10) return "••••••••";
  return `${k.slice(0, 5)}••••••••${k.slice(-4)}`;
}

/**
 * Parses one or multiple pasted API keys separated by newlines, commas, or spaces.
 * Deduplicates against existing browser-saved keys.
 */
export function parseBulkApiKeys(
  rawText: string,
  existing: UserApiKeyEntry[]
): UserApiKeyEntry[] {
  const existingSet = new Set(existing.map((e) => e.key.trim()));
  const tokens = rawText
    .split(/[\r\n,;\s]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 16);

  const additions: UserApiKeyEntry[] = [];
  let count = existing.length;

  for (const token of tokens) {
    if (existingSet.has(token)) continue;
    existingSet.add(token);
    count++;
    additions.push({
      id: genKeyId(),
      label: `Key ${count}`,
      key: token,
      enabled: true,
      addedAt: Date.now(),
    });
  }

  return additions;
}

export function loadEngineMode(): EngineMode {
  try {
    const val = localStorage.getItem(ENGINE_MODE_KEY);
    return val === "gemini" ? "gemini" : "builtin";
  } catch {
    return "builtin";
  }
}

export function saveEngineMode(mode: EngineMode): void {
  try {
    localStorage.setItem(ENGINE_MODE_KEY, mode);
  } catch {
    // ignore
  }
}

export function loadApiPacingSec(): number {
  try {
    const num = Number(localStorage.getItem(PACING_DELAY_KEY));
    if (Number.isFinite(num) && num >= 0 && num <= 8) return num;
  } catch {
    // ignore
  }
  return 1.5;
}

export function saveApiPacingSec(sec: number): void {
  try {
    localStorage.setItem(PACING_DELAY_KEY, String(sec));
  } catch {
    // ignore
  }
}
