import "dotenv/config";
import express, { type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === "production";

// Optional host-level fallback client (only used if a request does not provide x-gemini-api-key)
const serverApiKey = process.env.GEMINI_API_KEY || "";
const defaultAudioAi = serverApiKey
  ? new GoogleGenAI({
      apiKey: serverApiKey,
      apiVersion: "v1beta",
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    })
  : null;

function createTransientAudioClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
}

const ALLOWED_VOICES = new Set([
  "Kore",
  "Puck",
  "Charon",
  "Fenrir",
  "Zephyr",
  "Aoede",
  "Leda",
  "Orus",
  "Sulafat",
  "Vindemiatrix",
  "Algieba",
  "Iapetus",
]);

const ALLOWED_MODELS = new Set([
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
]);

const ALLOWED_BUILTIN_LOCALES = new Set(["bn", "bn-BD", "bn-IN"]);

const STYLE_PROMPTS: Record<string, string> = {
  documentary:
    "Natural, warm, authentic Bangladeshi Bangla narrator. Unhurried human cadence, clear pronunciation of conjuncts, gentle breath pauses at dari and commas, calm documentary tone with zero robotic flatness.",
  audiobook:
    "Intimate, soulful Bangla audiobook storyteller. Smooth expressive intonation, subtle emotional shading, natural human breathing and rhythmic pauses between sentences.",
  news:
    "Crisp, poised, authoritative Bangla broadcast news anchor. Clean articulation, steady pacing, natural sentence endings, refined studio warmth.",
  conversational:
    "Relaxed, friendly everyday Bangla speaker talking directly to a close listener. Warm approachable voice, natural flow, organic phrasing and light pauses.",
  storytelling:
    "Vivid, engaging Bangla literary narrator. Rich vocal warmth, dynamic emphasis on key phrases, expressive pauses that bring scenes to life without sounding theatrical.",
};

interface TtsRequestBody {
  text?: string;
  voice?: string;
  style?: string;
  customStyle?: string;
  language?: string;
  model?: string;
}

interface BuiltinTtsRequestBody {
  text?: string;
  language?: string;
}

function getEffectiveStyle(style?: string, customStyle?: string): string {
  const custom = (customStyle || "").trim().slice(0, 320);
  if (custom) {
    return `${custom} Speak in natural, human-like Bangla with realistic breath pauses and smooth prosody.`;
  }
  return STYLE_PROMPTS[style || "documentary"] || STYLE_PROMPTS.documentary;
}

function sanitizeKeyHeader(req: Request): string {
  const raw = req.headers["x-gemini-api-key"];
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  // Basic sanity check without logging or exposing the key
  if (trimmed.length < 16 || trimmed.length > 256 || /\s/.test(trimmed)) return "";
  return trimmed;
}

function extractRetrySeconds(msg: string): number | undefined {
  const match = msg.match(/retry(?:\s+in|\s+after)?\s+(\d+(?:\.\d+)?)\s*s/i);
  if (match) {
    const parsed = Math.ceil(Number(match[1]));
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 300) return parsed;
  }
  return undefined;
}

function extractApiErrorMessage(err: unknown): {
  status: number;
  message: string;
  code: string;
  retryAfterSec?: number;
} {
  if (err && typeof err === "object") {
    const anyErr = err as {
      status?: number;
      statusCode?: number;
      code?: number | string;
      message?: string;
      error?: { message?: string; code?: number; status?: string };
    };
    const status =
      (typeof anyErr.status === "number" && anyErr.status) ||
      (typeof anyErr.statusCode === "number" && anyErr.statusCode) ||
      (typeof anyErr.error?.code === "number" && anyErr.error.code) ||
      500;
    const rawMsg = anyErr.error?.message || anyErr.message || String(err);

    if (
      status === 401 ||
      status === 403 ||
      rawMsg.includes("API_KEY_INVALID") ||
      rawMsg.includes("PERMISSION_DENIED") ||
      rawMsg.includes("API key not valid")
    ) {
      return {
        status: status >= 400 && status < 600 ? status : 403,
        code: "INVALID_KEY",
        message: "This API key appears invalid or lacks permission for Gemini TTS.",
      };
    }

    if (status === 429 || rawMsg.includes("RESOURCE_EXHAUSTED") || /quota|rate limit/i.test(rawMsg)) {
      return {
        status: 429,
        code: "RATE_LIMIT",
        retryAfterSec: extractRetrySeconds(rawMsg) ?? 45,
        message: "Rate limit or quota reached for this API key.",
      };
    }

    return {
      status: status >= 400 && status < 600 ? status : 500,
      code: "UPSTREAM_ERROR",
      message: rawMsg.slice(0, 260),
    };
  }
  return { status: 500, code: "UNKNOWN", message: String(err).slice(0, 260) };
}

function isTransientServerStatus(status: number): boolean {
  return status === 500 || status === 502 || status === 503 || status === 504;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function synthesizeWithGeminiTts(params: {
  client: GoogleGenAI;
  text: string;
  voice: string;
  stylePrompt: string;
  model: string;
  language: string;
}): Promise<{ data: string; mimeType: string }> {
  const { client, text, voice, stylePrompt, model, language } = params;

  const languageCandidates = [language, "bn", undefined].filter(
    (v, idx, arr) => arr.indexOf(v) === idx
  );

  let lastError: unknown;

  for (let langIdx = 0; langIdx < languageCandidates.length; langIdx++) {
    const langCandidate = languageCandidates[langIdx];

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const speechConfigItem: { voice: string; language?: string } = { voice };
        if (langCandidate) {
          speechConfigItem.language = langCandidate;
        }

        const interaction = await client.interactions.create({
          model,
          input: [
            {
              type: "text",
              text,
              annotations: [
                {
                  type: "speech_metadata",
                  style: stylePrompt,
                },
              ],
            },
          ],
          response_format: { type: "audio" },
          generation_config: {
            speech_config: [speechConfigItem],
          },
          store: false,
        });

        let audioData = interaction.output_audio?.data;
        let audioMime = interaction.output_audio?.mime_type || "audio/wav";

        if (!audioData && Array.isArray(interaction.steps)) {
          for (const step of interaction.steps) {
            if (step.type === "model_output" && Array.isArray(step.content)) {
              for (const block of step.content) {
                if (block.type === "audio" && block.data) {
                  audioData = block.data;
                  audioMime = block.mime_type || audioMime;
                  break;
                }
              }
            }
            if (audioData) break;
          }
        }

        if (!audioData) {
          throw new Error("Voice synthesis returned no audio data for this text chunk.");
        }

        return { data: audioData, mimeType: audioMime };
      } catch (err) {
        lastError = err;
        const { status, message } = extractApiErrorMessage(err);

        if (
          status === 400 &&
          langIdx < languageCandidates.length - 1 &&
          /language|locale|bn-BD|bn-IN|speech_config/i.test(message)
        ) {
          break;
        }

        // Only retry transient 5xx here; 429 rate-limits return immediately so client rotates to next API key fast!
        if (isTransientServerStatus(status) && attempt < 1) {
          await sleep(800 + Math.floor(Math.random() * 300));
          continue;
        }

        throw err;
      }
    }
  }

  throw lastError || new Error("Speech synthesis failed.");
}

// Fetch real Bangla MP3 phrase from Google Translate TTS (no API key required)
async function fetchBuiltinBanglaAudio(text: string, locale: string): Promise<Buffer> {
  const safeLocale = ALLOWED_BUILTIN_LOCALES.has(locale) ? locale : "bn-BD";
  const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(safeLocale)}&q=${encodeURIComponent(text)}`;

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await fetch(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          Accept: "audio/mpeg,audio/*;q=0.9,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(15000),
      });

      if (!resp.ok) {
        throw new Error(`Built-in voice endpoint returned HTTP ${resp.status}`);
      }

      const contentType = (resp.headers.get("content-type") || "").toLowerCase();
      if (!contentType.startsWith("audio/") && !contentType.includes("octet-stream")) {
        throw new Error("Built-in voice returned an unexpected content type.");
      }

      const arrBuf = await resp.arrayBuffer();
      if (arrBuf.byteLength < 256) {
        throw new Error("Built-in voice returned empty audio data.");
      }
      return Buffer.from(arrBuf);
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        await sleep(500 * Math.pow(2, attempt));
      }
    }
  }

  throw lastErr || new Error("Could not reach built-in Bangla voice service.");
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      builtinAvailable: true,
      hasApiKey: Boolean(serverApiKey),
    });
  });

  // Mode 1: Unlimited Built-In Bangla Voice (No API key needed!)
  app.post("/api/tts/builtin", async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as BuiltinTtsRequestBody;
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) {
        res.status(400).json({ error: "Text phrase cannot be empty." });
        return;
      }
      if (text.length > 220) {
        res.status(400).json({
          error: "Built-in phrase exceeds 220 characters. Split into shorter phrases.",
        });
        return;
      }

      const locale =
        typeof body.language === "string" && ALLOWED_BUILTIN_LOCALES.has(body.language)
          ? body.language
          : "bn-BD";

      const mp3Buffer = await fetchBuiltinBanglaAudio(text, locale);
      res.json({
        audioBase64: mp3Buffer.toString("base64"),
        mimeType: "audio/mpeg",
        engine: "builtin",
        language: locale,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Built-in Bangla voice failed.";
      console.error("[Builtin TTS Error]", msg);
      res.status(502).json({ error: msg });
    }
  });

  // Mode 2: Gemini TTS Chunk (uses transient browser-provided x-gemini-api-key header; never stored or logged!)
  app.post("/api/tts/chunk", async (req: Request, res: Response) => {
    try {
      const userKey = sanitizeKeyHeader(req);
      const client = userKey ? createTransientAudioClient(userKey) : defaultAudioAi;

      if (!client) {
        res.status(401).json({
          code: "MISSING_KEY",
          error: "Add your Gemini API key in Voice & Pacing (stored only in your browser) to use Gemini API mode.",
        });
        return;
      }

      const body = (req.body || {}) as TtsRequestBody;
      const text = typeof body.text === "string" ? body.text.trim() : "";

      if (!text) {
        res.status(400).json({ error: "Text chunk cannot be empty." });
        return;
      }
      if (text.length > 3500) {
        res.status(400).json({ error: "Text chunk exceeds 3500 characters." });
        return;
      }

      const voice = typeof body.voice === "string" && ALLOWED_VOICES.has(body.voice) ? body.voice : "Kore";
      const model =
        typeof body.model === "string" && ALLOWED_MODELS.has(body.model)
          ? body.model
          : "gemini-3.8-flash-lite-tts";
      const language =
        body.language === "bn-IN" || body.language === "bn-BD" ? body.language : "bn-BD";
      const stylePrompt = getEffectiveStyle(body.style, body.customStyle);

      const result = await synthesizeWithGeminiTts({
        client,
        text,
        voice,
        stylePrompt,
        model,
        language,
      });

      res.json({
        audioBase64: result.data,
        mimeType: result.mimeType,
        voice,
        model,
        language,
      });
    } catch (err) {
      const { status, message, code, retryAfterSec } = extractApiErrorMessage(err);
      console.error("[TTS Error]", status, code);
      res.status(status).json({ error: message, code, retryAfterSec });
    }
  });

  // Voice Preview (supports both Built-in and Gemini API key via x-gemini-api-key header)
  app.post("/api/tts/preview", async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as TtsRequestBody & { engineMode?: string };
      const sampleText =
        typeof body.text === "string" && body.text.trim().length > 0 && body.text.trim().length <= 190
          ? body.text.trim()
          : "নমস্কার। কথা স্টুডিওতে আপনাকে স্বাগতম। আপনার দীর্ঘ বাংলা স্ক্রিপ্ট এখন স্বাভাবিক কণ্ঠে শোনা যাবে।";

      if (body.engineMode === "builtin") {
        const locale =
          typeof body.language === "string" && ALLOWED_BUILTIN_LOCALES.has(body.language)
            ? body.language
            : "bn-BD";
        const mp3Buffer = await fetchBuiltinBanglaAudio(sampleText, locale);
        res.json({
          audioBase64: mp3Buffer.toString("base64"),
          mimeType: "audio/mpeg",
          engine: "builtin",
        });
        return;
      }

      const userKey = sanitizeKeyHeader(req);
      const client = userKey ? createTransientAudioClient(userKey) : defaultAudioAi;
      if (!client) {
        res.status(401).json({
          code: "MISSING_KEY",
          error: "Add a Gemini API key in your browser key list first.",
        });
        return;
      }

      const voice = typeof body.voice === "string" && ALLOWED_VOICES.has(body.voice) ? body.voice : "Kore";
      const model =
        typeof body.model === "string" && ALLOWED_MODELS.has(body.model)
          ? body.model
          : "gemini-3.8-flash-lite-tts";
      const language =
        body.language === "bn-IN" || body.language === "bn-BD" ? body.language : "bn-BD";
      const stylePrompt = getEffectiveStyle(body.style, body.customStyle);

      const result = await synthesizeWithGeminiTts({
        client,
        text: sampleText,
        voice,
        stylePrompt,
        model,
        language,
      });

      res.json({
        audioBase64: result.data,
        mimeType: result.mimeType,
        voice,
        model,
      });
    } catch (err) {
      const { status, message, code, retryAfterSec } = extractApiErrorMessage(err);
      console.error("[TTS Preview Error]", status, code);
      res.status(status).json({ error: message, code, retryAfterSec });
    }
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== "true",
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req: Request, res: Response) => {
      const indexFile = path.join(distPath, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build output missing. Run npm run build first.");
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Kotha server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
