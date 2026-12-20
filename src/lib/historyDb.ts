import type {
  AudioChunkRecord,
  ScriptPayloadRecord,
  SessionRecord,
  StorageSummary,
} from "../types";

const DB_NAME = "kotha_studio_db";
const DB_VERSION = 1;

const STORE_SESSIONS = "sessions";
const STORE_SCRIPTS = "scripts";
const STORE_AUDIO_CHUNKS = "audioChunks";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;

      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        const store = db.createObjectStore(STORE_SESSIONS, { keyPath: "id" });
        store.createIndex("updatedAt", "updatedAt", { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_SCRIPTS)) {
        db.createObjectStore(STORE_SCRIPTS, { keyPath: "sessionId" });
      }

      if (!db.objectStoreNames.contains(STORE_AUDIO_CHUNKS)) {
        const store = db.createObjectStore(STORE_AUDIO_CHUNKS, { keyPath: "key" });
        store.createIndex("sessionId", "sessionId", { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error("Could not open IndexedDB storage."));
    };
  });

  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted."));
  });
}

export async function listSessions(): Promise<SessionRecord[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_SESSIONS, "readonly");
  const store = tx.objectStore(STORE_SESSIONS);
  const items = (await reqToPromise(store.getAll())) as SessionRecord[];
  items.sort((a, b) => b.updatedAt - a.updatedAt);
  return items;
}

export async function getSession(sessionId: string): Promise<SessionRecord | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE_SESSIONS, "readonly");
  return (await reqToPromise(tx.objectStore(STORE_SESSIONS).get(sessionId))) as
    | SessionRecord
    | undefined;
}

export async function upsertSession(session: SessionRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_SESSIONS, "readwrite");
  tx.objectStore(STORE_SESSIONS).put(session);
  await txDone(tx);
}

export async function saveScriptPayload(payload: ScriptPayloadRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_SCRIPTS, "readwrite");
  tx.objectStore(STORE_SCRIPTS).put(payload);
  await txDone(tx);
}

export async function getScriptPayload(
  sessionId: string
): Promise<ScriptPayloadRecord | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE_SCRIPTS, "readonly");
  return (await reqToPromise(tx.objectStore(STORE_SCRIPTS).get(sessionId))) as
    | ScriptPayloadRecord
    | undefined;
}

export async function saveAudioChunk(record: AudioChunkRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_AUDIO_CHUNKS, "readwrite");
  tx.objectStore(STORE_AUDIO_CHUNKS).put(record);
  await txDone(tx);
}

export async function getSessionAudioChunks(sessionId: string): Promise<AudioChunkRecord[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_AUDIO_CHUNKS, "readonly");
  const idx = tx.objectStore(STORE_AUDIO_CHUNKS).index("sessionId");
  const records = (await reqToPromise(idx.getAll(sessionId))) as AudioChunkRecord[];
  records.sort((a, b) => a.chunkIndex - b.chunkIndex);
  return records;
}

export async function deleteSessionAudio(sessionId: string): Promise<SessionRecord | undefined> {
  const db = await openDb();
  const tx = db.transaction([STORE_SESSIONS, STORE_AUDIO_CHUNKS, STORE_SCRIPTS], "readwrite");
  const audioStore = tx.objectStore(STORE_AUDIO_CHUNKS);
  const idx = audioStore.index("sessionId");

  await new Promise<void>((resolve, reject) => {
    const cursorReq = idx.openKeyCursor(sessionId);
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        audioStore.delete(cursor.primaryKey);
        cursor.continue();
      } else {
        resolve();
      }
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });

  const sessionStore = tx.objectStore(STORE_SESSIONS);
  const existing = (await reqToPromise(sessionStore.get(sessionId))) as SessionRecord | undefined;
  let updated: SessionRecord | undefined;

  if (existing) {
    updated = {
      ...existing,
      hasAudio: false,
      audioBytes: 0,
      completedChunks: 0,
      totalDurationSec: 0,
      status: existing.hasText ? "draft" : "draft",
      updatedAt: Date.now(),
    };
    sessionStore.put(updated);
  }

  const scriptStore = tx.objectStore(STORE_SCRIPTS);
  const script = (await reqToPromise(scriptStore.get(sessionId))) as
    | ScriptPayloadRecord
    | undefined;
  if (script) {
    const resetChunks = script.chunks.map((c) => ({
      ...c,
      status: "pending" as const,
      byteSize: 0,
      error: undefined,
    }));
    scriptStore.put({ ...script, chunks: resetChunks });
  }

  await txDone(tx);
  return updated;
}

export async function deleteSessionText(sessionId: string): Promise<SessionRecord | undefined> {
  const db = await openDb();
  const tx = db.transaction([STORE_SESSIONS, STORE_SCRIPTS], "readwrite");

  const scriptStore = tx.objectStore(STORE_SCRIPTS);
  const script = (await reqToPromise(scriptStore.get(sessionId))) as
    | ScriptPayloadRecord
    | undefined;

  if (script) {
    // Keep timing chunks/lines stripped of text only if audio still exists? Better: wipe raw text & text bodies cleanly
    const strippedLines = script.lines.map((l) => ({
      ...l,
      text: "",
    }));
    const strippedChunks = script.chunks.map((c) => ({
      ...c,
      text: "",
    }));
    scriptStore.put({
      sessionId,
      text: "",
      lines: strippedLines,
      chunks: strippedChunks,
    });
  }

  const sessionStore = tx.objectStore(STORE_SESSIONS);
  const existing = (await reqToPromise(sessionStore.get(sessionId))) as SessionRecord | undefined;
  let updated: SessionRecord | undefined;

  if (existing) {
    updated = {
      ...existing,
      hasText: false,
      textBytes: 0,
      wordCount: 0,
      charCount: 0,
      textSnippet: "(Saved text deleted)",
      updatedAt: Date.now(),
    };
    sessionStore.put(updated);
  }

  await txDone(tx);
  return updated;
}

export async function deleteSessionBookmarks(
  sessionId: string
): Promise<SessionRecord | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE_SESSIONS, "readwrite");
  const sessionStore = tx.objectStore(STORE_SESSIONS);
  const existing = (await reqToPromise(sessionStore.get(sessionId))) as SessionRecord | undefined;
  let updated: SessionRecord | undefined;

  if (existing) {
    updated = {
      ...existing,
      bookmarks: [],
      updatedAt: Date.now(),
    };
    sessionStore.put(updated);
  }

  await txDone(tx);
  return updated;
}

export async function deleteSessionFull(sessionId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_SESSIONS, STORE_SCRIPTS, STORE_AUDIO_CHUNKS], "readwrite");

  tx.objectStore(STORE_SESSIONS).delete(sessionId);
  tx.objectStore(STORE_SCRIPTS).delete(sessionId);

  const audioStore = tx.objectStore(STORE_AUDIO_CHUNKS);
  const idx = audioStore.index("sessionId");
  await new Promise<void>((resolve, reject) => {
    const cursorReq = idx.openKeyCursor(sessionId);
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        audioStore.delete(cursor.primaryKey);
        cursor.continue();
      } else {
        resolve();
      }
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });

  await txDone(tx);
}

export async function clearAllHistory(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_SESSIONS, STORE_SCRIPTS, STORE_AUDIO_CHUNKS], "readwrite");
  tx.objectStore(STORE_SESSIONS).clear();
  tx.objectStore(STORE_SCRIPTS).clear();
  tx.objectStore(STORE_AUDIO_CHUNKS).clear();
  await txDone(tx);
}

export function computeStorageSummary(sessions: SessionRecord[]): StorageSummary {
  let audioBytes = 0;
  let textBytes = 0;
  for (const s of sessions) {
    audioBytes += s.audioBytes || 0;
    textBytes += s.textBytes || 0;
  }
  return {
    sessionCount: sessions.length,
    audioBytes,
    textBytes,
    totalBytes: audioBytes + textBytes,
  };
}
